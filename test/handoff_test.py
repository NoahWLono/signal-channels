"""The optional handoff message is a local, unsent draft. No mail client required."""

import sys
import unittest
from copy import deepcopy
from email import policy
from email.message import EmailMessage
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from handoff import validate_draft

PDF = b"synthetic-review-attachment"
PLAIN = b"To: review@example.invalid\nSubject: Test draft\n\nLocal sample only.\n"


def example():
    mail = EmailMessage(policy=policy.SMTP)
    mail["X-Unsent"] = "1"
    mail["To"] = "review@example.invalid"
    mail["Subject"] = "Test draft"
    mail.set_content("Local sample only.", charset="utf-8", cte="quoted-printable")
    mail.add_attachment(PDF, maintype="application", subtype="pdf", filename="Channels-review.pdf")
    return mail


class DraftChecks(unittest.TestCase):
    def test_valid(self):
        validate_draft(example().as_bytes(), PLAIN, PDF)

    def test_mismatches(self):
        raw = example().as_bytes()
        for transcript, file in [
            (PLAIN.replace(b"review@", b"other@"), PDF),
            (PLAIN.replace(b"Test draft", b"Other"), PDF),
            (PLAIN.replace(b"Local", b"Different"), PDF),
            (PLAIN, PDF + b"-changed"),
        ]:
            with self.assertRaises(AssertionError):
                validate_draft(raw, transcript, file)

    def test_missing_or_wrong_unsent(self):
        for flag in (None, "0"):
            mail = example()
            del mail["X-Unsent"]
            if flag:
                mail["X-Unsent"] = flag
            with self.assertRaises(AssertionError):
                validate_draft(mail.as_bytes(), PLAIN, PDF)

    def test_unexpected_headers(self):
        for label in ("Cc", "Bcc", "From", "Sender", "Resent-To", "Reply-To"):
            mail = example()
            mail[label] = "other@example.invalid"
            with self.assertRaises(AssertionError):
                validate_draft(mail.as_bytes(), PLAIN, PDF)

    def test_multiple_recipients(self):
        mail = example()
        mail.replace_header("To", "review@example.invalid, other@example.invalid")
        transcript = PLAIN.replace(b"review@example.invalid", str(mail["To"]).encode())
        with self.assertRaises(AssertionError):
            validate_draft(mail.as_bytes(), transcript, PDF)

    def test_extra_parts(self):
        mail = example()
        extra = deepcopy(mail)
        extra.add_attachment(
            b"more", maintype="application", subtype="octet-stream", filename="more"
        )
        html = deepcopy(mail)
        html.get_payload(0).set_content("Local sample only.", subtype="html")
        renamed = deepcopy(mail)
        renamed.get_payload(1).replace_header(
            "Content-Disposition", 'attachment; filename="different.pdf"'
        )
        for changed in (extra, html, renamed):
            with self.assertRaises(AssertionError):
                validate_draft(changed.as_bytes(), PLAIN, PDF)


if __name__ == "__main__":
    unittest.main()
