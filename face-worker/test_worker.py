"""Run with: python -m unittest (inside the worker environment)."""
import unittest
import unittest.mock
from contextlib import contextmanager
from datetime import date, datetime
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


class FakeHaulDb:
    """The members with a death date, and the reminders that have been sent already."""

    def __init__(self, members, sent=()):
        # A member written without a gender, year or father has none in the database either.
        self.members = [(*member, None, None, None)[:7] for member in members]
        self.sent = set(sent)

    @contextmanager
    def transaction(self):
        sent_before = set(self.sent)
        try:
            yield
        except Exception:
            # Like the database: nothing counts as sent when the transaction fails.
            self.sent = sent_before
            raise

    def execute(self, sql, params=()):
        result = MagicMock()
        if sql.lstrip().startswith('SELECT'):
            result.fetchall.return_value = self.members
            return result
        # A haul notice is keyed by its Hijri year, a milestone notice by its day count.
        person_id, year_or_day_count, days_before = params
        key = (person_id, year_or_day_count, days_before)
        if key in self.sent:
            result.fetchone.return_value = None
        else:
            self.sent.add(key)
            result.fetchone.return_value = (person_id,)
        return result


class HaulNotificationTest(unittest.TestCase):
    # 12 December 2026 is 3 Rajab 1448 H, so 19 December is 10 Rajab and 11 January 3 Sya'ban.
    today = datetime(2026, 12, 12, 8, 0, tzinfo=worker.WIB)

    def announce(self, members, now=None, sent=()):
        db = FakeHaulDb(members, sent)
        send = MagicMock()
        worker.announce_haul(db, send, now or self.today)
        return db, send

    def test_reminds_seven_days_before_the_haul(self):
        _, send = self.announce([('a', 'Abdul Karim', 10, 7)])

        send.assert_called_once()
        days_left, haul, names = send.call_args.args
        self.assertEqual((days_left, haul.day, haul.month, names), (7, 10, 7, ['Abdul Karim']))

    def test_no_longer_reminds_thirty_days_before_the_haul(self):
        _, send = self.announce([('a', 'Abdul Karim', 3, 8)])

        send.assert_not_called()

    def test_stays_quiet_on_other_days(self):
        _, send = self.announce([('a', 'Abdul Karim', 11, 7), ('b', 'Siti Aminah', 4, 8)])

        send.assert_not_called()

    def test_sends_a_reminder_one_day_late_but_not_two(self):
        members = [('a', 'Abdul Karim', 10, 7)]
        one_day_late = datetime(2026, 12, 13, 8, 0, tzinfo=worker.WIB)
        two_days_late = datetime(2026, 12, 14, 8, 0, tzinfo=worker.WIB)

        self.assertEqual(self.announce(members, one_day_late)[1].call_args.args[0], 6)
        self.announce(members, two_days_late)[1].assert_not_called()

    def test_sends_each_reminder_only_once(self):
        members = [('a', 'Abdul Karim', 10, 7)]
        db, first = self.announce(members)
        second = MagicMock()

        worker.announce_haul(db, second, self.today)
        # The day after, the same reminder is still within its late days.
        worker.announce_haul(db, second, datetime(2026, 12, 13, 8, 0, tzinfo=worker.WIB))

        first.assert_called_once()
        second.assert_not_called()

    def test_sends_the_same_reminder_again_the_next_year(self):
        # 10 Rajab 1449 H is 8 December 2027.
        db, _ = self.announce([('a', 'Abdul Karim', 10, 7)])
        next_year = MagicMock()

        worker.announce_haul(db, next_year, datetime(2027, 12, 1, 8, 0, tzinfo=worker.WIB))

        next_year.assert_called_once()

    def test_a_failed_send_is_tried_again(self):
        members = [('a', 'Abdul Karim', 10, 7)]
        db = FakeHaulDb(members)

        with self.assertRaises(RuntimeError):
            worker.announce_haul(db, MagicMock(side_effect=RuntimeError('FCM is down')), self.today)
        retry = MagicMock()
        worker.announce_haul(db, retry, self.today)

        retry.assert_called_once()

    def test_members_with_the_same_date_share_one_notification(self):
        members = [('a', 'Yusuf Musyadad', 10, 7), ('b', 'Khunayati', 10, 7), ('c', 'Slamet', 10, 7)]
        _, send = self.announce(members)

        send.assert_called_once()
        self.assertEqual(send.call_args.args[2], ['Khunayati', 'Slamet', 'Yusuf Musyadad'])

    def test_sends_one_notification_for_each_distance(self):
        # 9 Rajab is 6 days away: the reminder of yesterday, sent one day late.
        _, send = self.announce([('a', 'Abdul Karim', 10, 7), ('b', 'Siti Aminah', 9, 7)])

        self.assertEqual(sorted(call.args[0] for call in send.call_args_list), [6, 7])

    def test_a_death_on_the_30th_has_the_haul_on_the_29th_of_a_short_month(self):
        # 29 Rabiul Awal 1448 H (a month of 29 days) is 11 September 2026.
        september = datetime(2026, 9, 4, 8, 0, tzinfo=worker.WIB)

        _, send = self.announce([('a', 'Abdul Karim', 30, 3)], september)

        self.assertEqual(send.call_args.args[1].day, 29)

    def test_a_death_on_the_30th_is_not_reminded_on_the_29th_of_a_long_month(self):
        # 29 Rajab 1448 H (a month of 30 days) is 7 January 2027.
        _, send = self.announce([('a', 'Abdul Karim', 30, 7)], datetime(2026, 12, 31, 8, 0, tzinfo=worker.WIB))

        send.assert_not_called()

    def test_sends_only_between_seven_in_the_morning_and_eight_in_the_evening(self):
        members = [('a', 'Abdul Karim', 10, 7)]
        too_early = datetime(2026, 12, 12, 6, 59, tzinfo=worker.WIB)
        too_late = datetime(2026, 12, 12, 20, 0, tzinfo=worker.WIB)

        self.announce(members, too_early)[1].assert_not_called()
        self.announce(members, too_late)[1].assert_not_called()

    def test_removes_the_deceased_mark_from_the_name(self):
        _, send = self.announce([('a', 'Abdul Karim (W)', 10, 7)])

        self.assertEqual(send.call_args.args[2], ['Abdul Karim'])

    def test_calls_a_man_almarhum_and_a_woman_almarhumah(self):
        _, send = self.announce([
            ('a', 'Abdul Karim (W)', 10, 7, 'male'),
            ('b', 'Siti Aminah (W)', 10, 7, 'female'),
            ('c', 'Slamet', 10, 7, None),
        ])

        self.assertEqual(
            send.call_args.args[2],
            ['almarhum Abdul Karim', 'almarhumah Siti Aminah', 'Slamet'],
        )

    def test_the_message_names_the_member_and_the_date(self):
        haul = worker.Hijri(1448, 7, 10)

        self.assertEqual(
            worker.haul_message(7, haul, ['almarhum Abdul Karim']),
            'Haul almarhum Abdul Karim 7 hari lagi (10 Rajab).',
        )
        self.assertEqual(
            worker.haul_message(7, haul, ['almarhumah Siti Aminah', 'Slamet', 'Yusuf']),
            'Haul almarhumah Siti Aminah dan 2 lainnya 7 hari lagi (10 Rajab).',
        )

    def test_the_notification_opens_the_haul_calendar(self):
        with unittest.mock.patch.object(worker, 'messaging') as messaging:
            worker.send_haul_notification(7, worker.Hijri(1448, 7, 10), ['Abdul Karim'])

        message = messaging.Message.call_args.kwargs
        self.assertEqual(message['topic'], 'haul')
        self.assertEqual(message['data'], {'screen': 'Wafat'})
        messaging.send.assert_called_once()

    def test_every_notification_has_a_sound_on_ios(self):
        day = date(2026, 12, 19)
        with unittest.mock.patch.object(worker.messaging, 'send') as send:
            worker.send_new_photos_notification(12)
            worker.send_haul_notification(7, worker.Hijri(1448, 7, 10), ['Abdul Karim'])
            worker.send_milestone_notification(7, 40, day, ['Abdul Karim'])

        sounds = [call.args[0].apns.payload.aps.sound for call in send.call_args_list]
        self.assertEqual(sounds, ['default', 'default', 'default'])


class PatronymicTest(unittest.TestCase):
    today = datetime(2026, 12, 12, 8, 0, tzinfo=worker.WIB)

    def haul_names(self, *members):
        send = MagicMock()
        worker.announce_haul(FakeHaulDb(members), send, self.today)
        return send.call_args.args[2]

    def test_adds_bin_or_binti_with_the_father(self):
        names = self.haul_names(
            ('a', 'Abdul Karim (W)', 10, 7, 'male', None, 'Munawar (W)'),
            ('b', 'Siti Aminah', 10, 7, 'female', None, 'H. Asrori (W)'),
        )

        self.assertEqual(names, [
            'almarhum Abdul Karim bin Munawar',
            'almarhumah Siti Aminah binti H. Asrori',
        ])

    def test_leaves_out_bin_without_a_father_or_a_gender(self):
        names = self.haul_names(
            ('a', 'Abdul Karim', 10, 7, 'male'),
            ('b', 'Slamet', 10, 7, None, None, 'Munawar'),
        )

        self.assertEqual(names, ['almarhum Abdul Karim', 'Slamet'])

    def test_the_fortieth_day_reminder_names_the_father_too(self):
        send = MagicMock()
        member = ('a', 'Abdul Karim', 30, 5, 'male', 1448, 'Munawar (W)')

        worker.announce_milestones(FakeHaulDb([member]), send, self.today)

        self.assertEqual(send.call_args.args[3], ['almarhum Abdul Karim bin Munawar'])


class MilestoneNotificationTest(unittest.TestCase):
    # Saturday 19 December 2026 (10 Rajab 1448 H) is 7 days from today. It is the 40th day for a
    # death on 30 Jumadil Awal 1448 H, and the 100th day for one on 29 Rabiul Awal 1448 H.
    today = datetime(2026, 12, 12, 8, 0, tzinfo=worker.WIB)
    died_40_days_before = ('a', 'Abdul Karim (W)', 30, 5, 'male', 1448)
    died_100_days_before = ('b', 'Siti Aminah', 29, 3, 'female', 1448)

    def announce(self, members, now=None):
        db = FakeHaulDb(members)
        send = MagicMock()
        worker.announce_milestones(db, send, now or self.today)
        return db, send

    def test_reminds_seven_days_before_the_fortieth_day(self):
        _, send = self.announce([self.died_40_days_before])

        send.assert_called_once_with(7, 40, date(2026, 12, 19), ['almarhum Abdul Karim'])

    def test_reminds_seven_days_before_the_hundredth_day(self):
        _, send = self.announce([self.died_100_days_before])

        send.assert_called_once_with(7, 100, date(2026, 12, 19), ['almarhumah Siti Aminah'])

    def test_sends_a_reminder_one_day_late_but_not_early_or_two_late(self):
        def on(day):
            return self.announce([self.died_40_days_before], datetime(2026, 12, day, 8, 0, tzinfo=worker.WIB))[1]

        on(11).assert_not_called()
        self.assertEqual(on(13).call_args.args[0], 6)
        on(14).assert_not_called()

    def test_sends_each_reminder_only_once(self):
        db, first = self.announce([self.died_40_days_before])
        second = MagicMock()

        worker.announce_milestones(db, second, datetime(2026, 12, 13, 8, 0, tzinfo=worker.WIB))

        first.assert_called_once()
        second.assert_not_called()

    def test_a_failed_send_is_tried_again(self):
        db = FakeHaulDb([self.died_40_days_before])

        with self.assertRaises(RuntimeError):
            worker.announce_milestones(db, MagicMock(side_effect=RuntimeError('FCM is down')), self.today)
        retry = MagicMock()
        worker.announce_milestones(db, retry, self.today)

        retry.assert_called_once()

    def test_skips_dates_that_cannot_be_counted_from(self):
        _, send = self.announce([
            ('a', 'Tanpa Tahun', 30, 5, 'male', None),
            ('b', 'Sebelum Kalender', 30, 5, 'male', 1320),
            self.died_100_days_before,
        ])

        send.assert_called_once()
        self.assertEqual(send.call_args.args[3], ['almarhumah Siti Aminah'])

    def test_a_death_on_the_30th_of_a_29_day_month_counts_as_the_day_after_the_29th(self):
        # Rabiul Awal 1448 H has 29 days, and 29 Rabiul Awal is 11 September 2026.
        self.assertEqual(worker.gregorian_death_date(30, 3, 1448), date(2026, 9, 12))

    def test_stays_quiet_at_night(self):
        too_early = datetime(2026, 12, 12, 6, 59, tzinfo=worker.WIB)

        self.announce([self.died_40_days_before], too_early)[1].assert_not_called()

    def test_the_message_names_the_day_count_member_and_date(self):
        self.assertEqual(
            worker.milestone_message(7, 40, date(2026, 12, 19), ['almarhum Abdul Karim']),
            '40 hari almarhum Abdul Karim 7 hari lagi (10 Rajab).',
        )

    def test_the_notification_opens_the_haul_calendar(self):
        with unittest.mock.patch.object(worker, 'messaging') as messaging:
            worker.send_milestone_notification(7, 100, date(2026, 12, 19), ['Abdul Karim'])

        message = messaging.Message.call_args.kwargs
        self.assertEqual(message['topic'], 'haul')
        self.assertEqual(message['data'], {'screen': 'Wafat'})
        self.assertEqual(messaging.Notification.call_args.kwargs['title'], 'Pengingat 100 hari')
        messaging.send.assert_called_once()


if __name__ == '__main__':
    unittest.main()
