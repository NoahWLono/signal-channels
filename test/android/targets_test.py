"""Exercise Android test selection with synthetic ADB responses only."""

import unittest
from unittest.mock import Mock

from target import select, vacant

SIM = "CHANNEL_EMULATOR"
USB = "CHANNEL_TEST_PHONE_SERIAL"
EMULATOR = "emulator-5554"
PHONE = "example-device-123"


class TestTarget(unittest.TestCase):
    def test_build_has_no_implicit_target(self):
        self.assertIsNone(select({"ANDROID_SERIAL": PHONE}))
        self.assertIsNone(select({}))

    def test_ambiguous_or_blank(self):
        for env in (
            {SIM: EMULATOR, USB: PHONE},
            {SIM: ""},
            {USB: ""},
            {USB: EMULATOR},
            {SIM: PHONE},
        ):
            with self.assertRaises(ValueError):
                select(env)

    def test_reject_network_and_invalid_selectors(self):
        for value in ("-d", "one two", "*", "../phone", "127.0.0.1:5555", "unknown:1", "x\n"):
            with self.assertRaises(ValueError):
                select({USB: value})

    def test_usb(self):
        target = select({USB: PHONE})
        self.assertNotIn(PHONE, repr(target))
        mock = Mock(side_effect=["device\n", "usb:1-2\n", "", "0", "1", "35"])
        self.assertEqual(35, target.check(mock))
        self.assertTrue(target.phone)
        self.assertIn("USB", target.description)
        self.assertTrue(
            all(
                c.args[:2] in [("get-state",), ("get-devpath",), ("shell", "getprop")]
                for c in mock.call_args_list
            )
        )

    def test_emulator(self):
        target = select({SIM: EMULATOR})
        self.assertFalse(target.phone)
        for flags in [("1", ""), ("", "1"), ("1", "1")]:
            self.assertEqual(36, target.check(Mock(side_effect=["device", *flags, "1", "36"])))

    def test_wrong_device(self):
        for reply in (["offline"], ["device", "unknown"], ["device", "usb:1", "1", "0"]):
            with self.assertRaises(RuntimeError):
                select({USB: PHONE}).check(Mock(side_effect=reply))
        with self.assertRaises(RuntimeError):
            select({SIM: EMULATOR}).check(Mock(side_effect=["device", "", ""]))

    def test_old_or_unready(self):
        for reply in (
            ["device", "1", "", "0"],
            ["device", "1", "", "1", "28"],
            ["device", "1", "", "1", ""],
        ):
            with self.assertRaises(RuntimeError):
                select({SIM: EMULATOR}).check(Mock(side_effect=reply))

    def test_package_and_port_conflicts(self):
        pkg = "local.webview.control"
        for reply in (["package:" + pkg], ["Failure"], ["", "transport tcp:22334 tcp:22334"]):
            with self.assertRaises(RuntimeError):
                vacant(Mock(side_effect=reply), pkg, "tcp:22334")
        vacant(Mock(side_effect=["", "transport tcp:22334 tcp:22334"]), pkg, "tcp:33445")


if __name__ == "__main__":
    unittest.main()
