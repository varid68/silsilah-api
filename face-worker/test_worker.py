"""Run with: python -m unittest (inside the worker environment)."""
import unittest
from unittest.mock import MagicMock

import cv2
import numpy as np

import worker


def unit(*values):
    vector = np.asarray(values, dtype=np.float32)
    return vector / np.linalg.norm(vector)


class FindGroupTest(unittest.TestCase):
    known_faces = [('mother', unit(1, 0, 0)), ('child', unit(0, 1, 0))]

    def test_joins_the_most_similar_group(self):
        self.assertEqual(worker.find_group(unit(1, 0.4, 0), self.known_faces, set()), 'mother')

    def test_starts_a_new_group_for_an_unknown_face(self):
        self.assertIsNone(worker.find_group(unit(0, 0, 1), self.known_faces, set()))

    def test_does_not_use_a_group_twice_in_one_photo(self):
        self.assertIsNone(worker.find_group(unit(1, 0, 0), self.known_faces, {'mother'}))


class FacePictureTest(unittest.TestCase):
    image = np.zeros((600, 800, 3), dtype=np.uint8)

    def test_position_is_a_share_of_the_photo_and_stays_inside_it(self):
        self.assertEqual(worker.box_shares(self.image, (-20, 150, 200, 300)), (0.0, 0.25, 0.25, 0.25))

    def test_avatar_is_square_even_for_a_face_at_the_edge(self):
        data = worker.make_avatar(self.image, (700, 500, 800, 600))

        avatar = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
        self.assertEqual(avatar.shape, (worker.AVATAR_SIDE, worker.AVATAR_SIDE, 3))


class NotificationTest(unittest.TestCase):
    def db(self, new_photos):
        db = MagicMock()
        db.execute.return_value.rowcount = new_photos
        return db

    def test_sends_one_notification_for_all_new_photos(self):
        send = MagicMock()

        worker.announce_new_photos(self.db(12), send)

        send.assert_called_once_with(12)

    def test_stays_quiet_without_new_photos(self):
        send = MagicMock()

        worker.announce_new_photos(self.db(0), send)

        send.assert_not_called()


if __name__ == '__main__':
    unittest.main()
