import datetime as dt
from pathlib import Path
import runpy
import sqlite3
import tempfile
import unittest

TRAFFIC = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts/dot-traffic'))


SCHEMA = '''
CREATE TABLE IF NOT EXISTS profiles (uuid TEXT PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS link (
    bucket INTEGER, network TEXT, iface TEXT, rx INTEGER, tx INTEGER,
    first REAL, last REAL, seconds REAL, resets INTEGER,
    PRIMARY KEY (bucket, network, iface)
);
CREATE TABLE IF NOT EXISTS app (
    bucket INTEGER, network TEXT, iface TEXT, name TEXT, rx INTEGER, tx INTEGER,
    PRIMARY KEY (bucket, network, iface, name)
);
CREATE TABLE IF NOT EXISTS capture (
    bucket INTEGER, network TEXT, iface TEXT, first REAL, last REAL, frames INTEGER,
    tcp_rx INTEGER, tcp_tx INTEGER, udp_rx INTEGER, udp_tx INTEGER, other_rx INTEGER, other_tx INTEGER,
    PRIMARY KEY (bucket, network, iface)
);
'''


class TrafficTests(unittest.TestCase):
    def test_profile_changes_and_reset_coverage(self):
        start = dt.datetime(2026, 12, 7, 9, tzinfo=dt.timezone.utc).timestamp()
        with sqlite3.connect(":memory:") as db:
            db.executescript(SCHEMA)
            db.executemany("INSERT INTO profiles VALUES (?, ?)", [("green-id", "green"), ("phone-id", "phone")])
            for network, rx, tx, resets in [("", 50, 10, 1), ("green-id", 400, 20, 0), ("phone-id", 250, 20, 0)]:
                db.execute("INSERT INTO link VALUES (?, ?, 'wlan0', ?, ?, ?, ?, 10, ?)",
                           (start, network, rx, tx, start, start + 10, resets))
            db.execute("INSERT INTO app VALUES (?, 'green-id', 'wlan0', 'remmina', 350, 22)", (start,))
            rows = TRAFFIC['summary'](db, dt.date(2026, 12, 6), dt.date(2026, 12, 9), None, 'total')
        by_network = {row['network']: row for row in rows}
        self.assertEqual(by_network['green']['rx_bytes'], 400)
        self.assertEqual(by_network['green']['rx_unattributed_bytes'], 50)
        self.assertEqual(by_network['green']['tx_app_excess_bytes'], 2)
        self.assertEqual(by_network['phone']['rx_bytes'], 250)
        self.assertEqual(by_network['Unassigned network']['rx_bytes'], 50)
        self.assertEqual(by_network['Unassigned network']['counter_resets'], 1)

    def test_capture_breakdown_preserves_legacy_totals_and_reports_signed_difference(self):
        stamp = dt.datetime(2026, 12, 10, 12, tzinfo=dt.timezone.utc).timestamp()
        since, before = dt.date(2026, 12, 9), dt.date(2026, 12, 12)
        report = TRAFFIC['summary']
        with sqlite3.connect(':memory:') as db:
            db.executescript(SCHEMA.split('CREATE TABLE IF NOT EXISTS capture')[0])
            db.execute("INSERT INTO profiles VALUES ('phone-id', 'phone')")
            db.execute('INSERT INTO link VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                       (stamp, 'phone-id', 'wlan0', 1000, 900, stamp, stamp + 10, 10, 0))
            db.execute("INSERT INTO app VALUES (?, 'phone-id', 'wlan0', 'chrome', 400, 600)", (stamp,))
            legacy, = report(db, since, before, 'phone', 'total')
            db.executescript(SCHEMA)
            db.execute("INSERT INTO capture VALUES (?, 'phone-id', 'wlan0', ?, ?, 2, 250, 40, 100, 260, 20, 20)",
                       (stamp, stamp + 5, stamp + 10))
            current, = report(db, since, before, 'phone', 'total')
        self.assertIsNone(legacy['capture'])
        self.assertEqual(current['rx_unattributed_bytes'], legacy['rx_unattributed_bytes'])
        self.assertEqual(current['tx_unattributed_bytes'], 300)
        self.assertEqual(current['capture']['frames'], 2)
        self.assertEqual(current['capture']['unidentified']['udp'], {'rx_bytes': 100, 'tx_bytes': 260})
        self.assertEqual(current['capture']['rx_remaining_difference_bytes'], 230)
        self.assertEqual(current['capture']['tx_remaining_difference_bytes'], -20)

    def test_domain_activity_is_split_between_matching_traffic_windows(self):
        first = dt.datetime(2026, 12, 9, 7, 0).timestamp()
        second = first + 900
        third = second + 900
        period = TRAFFIC['period_at']
        rows = [{'period': period(stamp, '15min')} for stamp in (first, second)]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'hourswatch.csv'
            path.write_text(
                'Date,Website Domain,Visit Start Time,Visit End Time,Duration in Seconds\n'
                '2026-12-09,example.org,2026-12-09 07:14:30,2026-12-09 07:31:00,990\n',
                encoding='utf-8-sig',
            )
            totals = TRAFFIC['activity_totals'](rows, TRAFFIC['site_activity'](path))
        self.assertEqual(totals[period(first, '15min')]['example.org'], 30)
        self.assertEqual(totals[period(second, '15min')]['example.org'], 900)
        self.assertNotIn(period(third, '15min'), totals)

    def test_activitywatch_site_output_omits_paths_titles_and_private_tabs(self):
        stamp = '2026-12-09T12:00:00Z'
        sites = [
            {'timestamp': stamp, 'duration': 75,
             'data': {'url': 'https://user@example.org/private?q=secret#note', 'title': 'Private title'}},
            {'timestamp': stamp, 'duration': 10,
             'data': {'url': 'https://example.net/', 'incognito': True}},
            {'timestamp': stamp, 'duration': 10,
             'data': {'url': 'file:///home/user/private.html'}},
        ]
        expected_start = dt.datetime.fromisoformat(stamp).timestamp()
        self.assertEqual(
            list(TRAFFIC['event_intervals'](sites, TRAFFIC['browser_domain'])),
            [(expected_start, expected_start + 75, 'example.org')],
        )


if __name__ == '__main__':
    unittest.main()
