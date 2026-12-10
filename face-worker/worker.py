"""
Finds faces in new Memori photos and groups the ones that look like the same person.
Also tells the family when new photos have arrived.
"""
import logging
import os
import time
from uuid import uuid4

import boto3
import cv2
import firebase_admin
import numpy as np
import psycopg
from botocore.config import Config
from firebase_admin import messaging
from insightface.app import FaceAnalysis

MODEL_NAME = 'buffalo_l'
# Three sizes: close-up faces, normal photos, and small faces in group photos.
DETECTION_SIZES = [(128, 128), (640, 640), (1280, 1280)]
MIN_DETECTION_SCORE = 0.6
# Smaller faces are too blurry to tell people apart.
MIN_FACE_PIXELS = 48
# Cosine similarity from which two faces are taken to be the same person.
SAME_PERSON_SIMILARITY = 0.5
AVATAR_SIDE = 240
MAX_ATTEMPTS = 3
POLL_SECONDS = 60
# The app subscribes to this topic while a family account is signed in.
NOTIFICATION_TOPIC = 'memori'
# One notification per batch: sent once nobody has uploaded for this long.
QUIET_MINUTES = 10

log = logging.getLogger('face-worker')


class Storage:
    """The private R2 bucket that holds the photos."""

    def __init__(self):
        account_id = os.environ['R2_ACCOUNT_ID']
        self.bucket = os.environ['R2_BUCKET']
        self.client = boto3.client(
            's3',
            endpoint_url=f'https://{account_id}.r2.cloudflarestorage.com',
            aws_access_key_id=os.environ['R2_ACCESS_KEY_ID'],
            aws_secret_access_key=os.environ['R2_SECRET_ACCESS_KEY'],
            region_name='auto',
            # R2 rejects the extra checksums that newer SDK versions add by default.
            config=Config(
                request_checksum_calculation='when_required',
                response_checksum_validation='when_required',
            ),
        )

    def download(self, key):
        return self.client.get_object(Bucket=self.bucket, Key=key)['Body'].read()

    def upload(self, key, data):
        self.client.put_object(Bucket=self.bucket, Key=key, Body=data, ContentType='image/jpeg')

    def delete(self, key):
        self.client.delete_object(Bucket=self.bucket, Key=key)


def load_model():
    model = FaceAnalysis(
        name=MODEL_NAME,
        allowed_modules=['detection', 'recognition'],
        providers=['CPUExecutionProvider'],
    )
    model.prepare(ctx_id=-1, det_thresh=MIN_DETECTION_SCORE, det_size=DETECTION_SIZES)
    return model


def find_faces(model, image):
    faces = []
    for face in model.get(image):
        left, top, right, bottom = face.bbox
        if min(right - left, bottom - top) >= MIN_FACE_PIXELS:
            faces.append(face)
    return faces


def box_shares(image, box):
    """The face position as (x, y, width, height) shares of the photo."""
    image_height, image_width = image.shape[:2]
    left, right = np.clip([box[0], box[2]], 0, image_width) / image_width
    top, bottom = np.clip([box[1], box[3]], 0, image_height) / image_height
    return float(left), float(top), float(right - left), float(bottom - top)


def make_avatar(image, box):
    """A square JPEG around the face, with some room for hair and chin."""
    image_height, image_width = image.shape[:2]
    left, top, right, bottom = box
    side = int(min(max(right - left, bottom - top) * 1.4, image_width, image_height))
    x = int(np.clip((left + right) / 2 - side / 2, 0, image_width - side))
    y = int(np.clip((top + bottom) / 2 - side / 2, 0, image_height - side))
    square = image[y:y + side, x:x + side]
    avatar = cv2.resize(square, (AVATAR_SIDE, AVATAR_SIDE), interpolation=cv2.INTER_AREA)
    _, encoded = cv2.imencode('.jpg', avatar, [cv2.IMWRITE_JPEG_QUALITY, 85])
    return encoded.tobytes()


def find_group(embedding, known_faces, taken_groups):
    """The group of the most similar known face, if that face is similar enough."""
    best_group = None
    best_similarity = SAME_PERSON_SIMILARITY
    for group_id, known_embedding in known_faces:
        # One person cannot appear twice in the same photo.
        if group_id in taken_groups:
            continue
        similarity = float(np.dot(embedding, known_embedding))
        if similarity >= best_similarity:
            best_group = group_id
            best_similarity = similarity
    return best_group


def load_known_faces(db):
    rows = db.execute(
        'SELECT group_id, embedding FROM silsilah_memory.face WHERE model = %s',
        (MODEL_NAME,),
    ).fetchall()
    return [(group_id, np.asarray(embedding, dtype=np.float32)) for group_id, embedding in rows]


def process_photo(db, storage, model, photo_id, known_faces):
    data = storage.download(f'photos/{photo_id}.jpg')
    # imdecode turns the picture upright using the orientation saved by the camera.
    image = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError('The file is not a readable image')

    faces = find_faces(model, image)
    new_faces = []
    uploaded_keys = []
    try:
        with db.transaction():
            # Holds off a deletion until the faces are saved. A photo deleted meanwhile is skipped.
            still_there = db.execute(
                'SELECT 1 FROM silsilah_memory.photo WHERE id = %s FOR KEY SHARE',
                (photo_id,),
            ).fetchone()
            if not still_there:
                return 0
            save_faces(db, storage, image, photo_id, faces, known_faces, new_faces, uploaded_keys)
            db.execute(
                'UPDATE silsilah_memory.photo SET faces_processed_at = now() WHERE id = %s',
                (photo_id,),
            )
    except Exception:
        # Without their rows, these pictures could never be deleted later.
        for key in uploaded_keys:
            storage.delete(key)
        raise
    # Remembered only after the faces are really saved.
    known_faces.extend(new_faces)
    return len(faces)


def save_faces(db, storage, image, photo_id, faces, known_faces, new_faces, uploaded_keys):
    taken_groups = set()
    for face in faces:
        embedding = face.normed_embedding
        group_id = find_group(embedding, known_faces, taken_groups)
        if group_id is None:
            group_id = db.execute(
                'INSERT INTO silsilah_memory.face_group DEFAULT VALUES RETURNING id',
            ).fetchone()[0]
        taken_groups.add(group_id)

        face_id = uuid4()
        key = f'faces/{face_id}.jpg'
        storage.upload(key, make_avatar(image, face.bbox))
        uploaded_keys.append(key)
        db.execute(
            """
            INSERT INTO silsilah_memory.face
                (id, photo_id, group_id, box_x, box_y, box_width, box_height,
                 detection_score, model, embedding)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            """,
            (face_id, photo_id, group_id, *box_shares(image, face.bbox),
             float(face.det_score), MODEL_NAME, embedding.tolist()),
        )
        new_faces.append((group_id, embedding))


def process_pending(db, storage, model):
    pending = db.execute(
        """
        SELECT id FROM silsilah_memory.photo
        WHERE uploaded_at IS NOT NULL AND deleted_at IS NULL
            AND faces_processed_at IS NULL AND face_attempts < %s
        ORDER BY created_at
        """,
        (MAX_ATTEMPTS,),
    ).fetchall()
    if not pending:
        return

    known_faces = load_known_faces(db)
    for (photo_id,) in pending:
        # Counted first, so a photo that crashes the worker is not retried for ever.
        db.execute(
            'UPDATE silsilah_memory.photo SET face_attempts = face_attempts + 1 WHERE id = %s',
            (photo_id,),
        )
        try:
            face_count = process_photo(db, storage, model, photo_id, known_faces)
            log.info('Photo %s: %d faces', photo_id, face_count)
        except Exception:
            log.exception('Photo %s failed', photo_id)


def send_new_photos_notification(count):
    # No names or pictures: a notification also shows on the lock screen.
    messaging.send(messaging.Message(
        topic=NOTIFICATION_TOPIC,
        notification=messaging.Notification(
            title='Bani Asrori',
            body=f'{count} foto baru ditambahkan di Memori. Ketuk untuk melihat.',
        ),
        # The app opens this screen when the notification is tapped.
        data={'screen': 'Memori'},
    ))


def announce_new_photos(db, send):
    """Sends one notification for all new photos, after the uploading has stopped."""
    # If sending fails, the photos stay unannounced and are tried again.
    with db.transaction():
        count = db.execute(
            """
            UPDATE silsilah_memory.photo SET notified_at = now()
            WHERE uploaded_at IS NOT NULL AND deleted_at IS NULL AND notified_at IS NULL
                AND NOT EXISTS (
                    SELECT 1 FROM silsilah_memory.photo
                    WHERE notified_at IS NULL AND deleted_at IS NULL
                        AND uploaded_at > now() - make_interval(mins => %s)
                )
            """,
            (QUIET_MINUTES,),
        ).rowcount
        if count:
            send(count)
            log.info('Notified about %d new photos', count)


def main():
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
    storage = Storage()
    model = load_model()
    notify = 'GOOGLE_APPLICATION_CREDENTIALS' in os.environ
    if notify:
        firebase_admin.initialize_app()
    else:
        log.warning('Notifications are off: GOOGLE_APPLICATION_CREDENTIALS is not set')
    log.info('Waiting for photos')

    while True:
        try:
            # prepare_threshold=None: Supabase's pooler does not keep prepared statements.
            with psycopg.connect(
                os.environ['DATABASE_URL'], autocommit=True, prepare_threshold=None,
            ) as db:
                process_pending(db, storage, model)
                if notify:
                    try:
                        announce_new_photos(db, send_new_photos_notification)
                    except psycopg.OperationalError:
                        raise
                    except Exception:
                        log.exception('The notification was not sent')
        except psycopg.OperationalError:
            log.exception('The database is not reachable')
        time.sleep(POLL_SECONDS)


if __name__ == '__main__':
    main()
