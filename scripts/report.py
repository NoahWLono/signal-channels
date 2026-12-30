#!/usr/bin/env python3
"""Make the eight-page engineering brief from verified results and actual UI captures."""

import json
import os
from pathlib import Path

from reportlab.lib.colors import HexColor
from reportlab.lib.utils import ImageReader, simpleSplit
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas

root = Path(__file__).resolve().parents[1]
os.chdir(root)
fonts = Path(os.environ.get("CHANNELS_FONTS", "/usr/share/fonts/truetype/dejavu"))
for name, ttf in (("r", "DejaVuSans"), ("b", "DejaVuSans-Bold"), ("m", "DejaVuSansMono")):
    pdfmetrics.registerFont(TTFont(name, str(fonts / (ttf + ".ttf"))))


def evidence(key):
    return json.loads(Path("evidence", key + ".json").read_text())


cap = evidence("capacity")
walk = evidence("fanout")
net = evidence("network")
timed = evidence("timed-fanout")
soak = evidence("soak")
assert timed["authenticatedLocalReads"] == 5000000 and timed["expiredAttachmentRows"] == 0
assert soak["readers"] == 2048 and soak["verifiedDeliveries"] == 6144 and soak["remaining"] == 0
assert (
    soak["verifiedExpiredHeaders"] == 2048
    and soak["expiredBeforeRestart"]["remainingBodyRows"] == 0
)
linked = evidence("linked")["linked"]
days = evidence("channel-days")
assert days["customDays"] == [1, 3, 28, 90] and days["offlineUnlocks"] == 16
assert days["dormantReaderAfter90Days"] == [0, 5]
restore = evidence("restore-preparation")
assert restore["initialSlots"] == 5000000 and restore["unchangedSource"]
assert restore["encryptedBodies"] == [2, 1] and restore["visibleAfterRecovery"] == [1, 3]
idle = evidence("auto-lock")
assert idle["quietObservationSeconds"] >= 186 and len(idle["readers"]) == 3
assert all(reader["lockedRequests"] == 0 for reader in idle["readers"].values())
busy = evidence("occupied")["busyRoster"]
assert busy["roster"] == 5000000 and busy["bulkTicketRows"] == 4999952
assert busy["activeClients"] == 48 and busy["verifiedDeliveries"] == 1056
assert busy["waves"] == 97 and busy["pollSeconds"] == 150 and busy["signedPosts"] == 22
assert busy["retriedWithoutDuplication"] and busy["slotsReleasedAndReplaced"] == 48
assert evidence("desktop-account")["freshSetupForReplacement"]
assert evidence("desktop-account")["passphraseRequiredOnSameAccountRelink"]
assert linked["offlineWebKitExpiry"] and linked["laterPostReadOnBoth"]
assert linked["desktop"][1]["lockedAtStart"] and not linked["desktop"][1]["expiredTextObserved"]
assert evidence("recovery")["readmittedAfterRestart"] == 4096
assert evidence("android-host")["tests"] == 10
assert evidence("android-access")["total"] == 54 and evidence("android-access")["failures"] == 0
assert (
    evidence("host-apk")["minimumApi"] == 23
    and evidence("host-apk")["profileSelectionMarkersPresent"]
)
assert len(evidence("host-apk")["packages"]) == 5 and evidence("host-apk")["sameCode"]
assert evidence("desktop-profile")["asarSha256"] == evidence("desktop-host")["asarSha256"]
assert evidence("desktop-profile")["profiles"] == ["fresh", "reopened"]
assert evidence("expiry-wave")["cleanupBatches"] == [500, 500, 1]
for dataset, size, parallel in [("verified", 5000000, 16), ("verified-ohttp", 1000000, 128)]:
    checked = evidence(dataset)
    assert (
        checked["distinctSubscriptions"]
        == checked["acceptedPresentations"]
        == checked["verifiedAndDecryptedTimedPosts"]
        == size
    )
    assert checked["maximumReadsInFlight"] == parallel
runs = evidence("verification-attempts")["attempts"]
assert len(runs["verified-ohttp"]) == 4 and runs["verified-ohttp"][-1]["exit"] == 0
assert runs["verified-ohttp-full"][-1]["completedDistinct"] == 2308096
assert runs["verified-ohttp-full"][-1]["exit"] is None
delivery = "Five million subscriptions verified and decrypted one timed post in process. Over local OHTTP, one million did so with up to 128 reads at once and three restarts. A larger OHTTP test was still running at export."
assert cap["slots"] == walk["authenticatedLocalReads"] == 5000000
assert cap["overflow"] == "FULL" and walk["allEnvelopesMatch"]
assert net["signedPostDeliveries"] == 128 and net["remainingAfterLeave"] == 0
assert "fail 0" in Path("evidence/tests.txt").read_text()
W, H = 612, 792
Path("build").mkdir(exist_ok=True)
c = Canvas("build/Channels-review.pdf", pagesize=(W, H), invariant=True, pageCompression=1)
c.setTitle("Channels for Signal | 1.0 engineering review")
c.setAuthor("Private Channels project")
c.setSubject("An independent proposal for read-only encrypted broadcasts")
ink = "#14233E"
blue = "#2356D8"
muted = "#475D7C"
ice = "#F1F5FC"
light = "#E5EEFF"
line = "#D3E0F2"
purple = "#BED2FF"
white = "#FFFFFF"
green = "#006E62"


def box(x, y, w, h, fill, rad=12, stroke=None, lw=0.7):
    c.setFillColor(HexColor(fill))
    if stroke:
        c.setStrokeColor(HexColor(stroke))
    c.setLineWidth(lw)
    c.roundRect(x, H - y - h, w, h, rad, fill=1, stroke=int(stroke is not None))


def rule(x, y, x2, col=line):
    c.setLineWidth(0.7)
    c.setStrokeColor(HexColor(col))
    c.line(x, H - y, x2, H - y)


def label(s, x, y, size=10, f="r", col=ink, align="left"):
    w = pdfmetrics.stringWidth(s, f, size)
    if align == "right":
        x -= w
    if align == "center":
        x -= w / 2
    assert x >= 0 and x + w <= W and y < H, (x, y, s)
    c.setFillColor(HexColor(col))
    c.setFont(f, size)
    c.drawString(x, H - y, s)
    return w


def para(s, x, y, w, size=10, leading=14, col=muted, f="r", bottom=999):
    for row in simpleSplit(s, f, size, w):
        assert pdfmetrics.stringWidth(row, f, size) <= w + 0.5, row
        label(row, x, y, size, f, col)
        y += leading
    assert y - leading < bottom, (s, y - leading, bottom)
    return y


def pic(name, x, y, width, height=None):
    image = ImageReader(str(name))
    aw, ah = image.getSize()
    h = height or width * ah / aw
    c.drawImage(image, x, H - y - h, width, h, mask="auto")
    return h


def screen(name, x, y, w, r=9):
    image = Path("evidence/screenshots", name + ".png")
    aw, ah = ImageReader(str(image)).getSize()
    h = w * ah / aw
    box(x - 2, y + 3, w + 4, h + 2, "#C8D7F3", r + 2)
    c.saveState()
    p = c.beginPath()
    p.roundRect(x, H - y - h, w, h, r)
    c.clipPath(p, stroke=0)
    pic(image, x, y, w)
    c.restoreState()
    c.setStrokeColor(HexColor("#C7D6EB"))
    c.setLineWidth(0.7)
    c.roundRect(x, H - y - h, w, h, r, stroke=1, fill=0)


def page(n, title, head):
    c.bookmarkPage("p" + str(n))
    c.addOutlineEntry(head, "p" + str(n))
    pic("web/icon-192.png", 42, 30, 22)
    label("Channels", 72, 46, 12, "b")
    label(title.upper(), 570, 45, 8.8, "b", blue, "right")
    rule(42, 65, 570)
    rule(42, 742, 570)
    label("Independent engineering review    /    1.0 release candidate", 42, 762, 8.1, "r", muted)
    label(f"0{n}   /   08", 570, 762, 8.6, "b", blue, "right")
    label(head, 42, 111, 27 if n > 1 else 33, "b")


def note(y, title, copy, h=85):
    box(42, y, 528, h, ink, 13)
    label(title, 60, y + 24, 11.5, "b", white)
    para(copy, 60, y + 44, 487, 9.6, 13.5, "#DFE8FC", bottom=y + h - 7)


def finish():
    c.showPage()


def numbered(n, x, y, heading, copy, width=293):
    box(x, y - 14, 24, 24, light, 12)
    label(str(n), x + 12, y + 2, 10, "b", blue, "center")
    label(heading, x + 35, y + 1, 11.5, "b")
    para(copy, x + 35, y + 20, width - 35, 9.55, 13.4, bottom=y + 74)


page(1, "Product proposal", "Channels for Signal")
para(
    "A publisher sends one encrypted update. Followers can read it without revealing a member list to one another or to the publisher.",
    42,
    142,
    515,
    13,
    18,
    muted,
)
box(42, 188, 528, 333, light, 18)
screen("publisher", 57, 222, 411)
screen("reader", 421, 206, 135, 12)
label("Publisher on desktop", 60, 508, 8.5, "b", muted)
label("Read-only view", 489, 514, 8.1, "b", muted, "center")
for x, n, copy in [
    (42, "5,000,000", "active slots per channel"),
    (249, "1", "stored post per update"),
    (427, "3", "Signal client patches"),
]:
    label(n, x, 566, 25, "b", blue)
    label(copy, x, 587, 9.3, "r", muted)
para(
    "The candidate supports invitation-only text broadcasts, one publishing device, linked readers and encrypted local storage. It runs independently of live Signal accounts.",
    42,
    619,
    525,
    10.4,
    14.5,
    bottom=650,
)
note(
    657,
    "Decision requested",
    "Review the privacy model and the service design before a controlled pilot. The build has no Signal approval or production signatures. Use synthetic data only.",
    70,
)
finish()

page(2, "Product walkthrough", "Try a private broadcast")
para(
    "From the archive’s Service folder, use Node 24.14 or later in the 24.x line. Start two separate browser profiles. Tabs in the same profile share one vault.",
    42,
    139,
    520,
    10.9,
    15,
    bottom=169,
)
box(42, 179, 528, 64, ink, 11)
label("node server.mjs", 60, 204, 12.5, "m", white)
label("http://127.0.0.1:4317/", 60, 225, 10.5, "m", purple)
screen("check-invitation", 398, 274, 162, 12)
numbered(
    1,
    42,
    288,
    "Publish from profile A",
    "Choose a private passphrase and create a channel. Publish a short update. Only this device retains the signing state.",
    325,
)
numbered(
    2,
    42,
    377,
    "Share a secret invitation",
    "Choose Invite followers. Include the latest post or allow only future posts. Send the text privately or scan its QR code using a trusted reader.",
    325,
)
numbered(
    3,
    42,
    466,
    "Verify in profile B",
    "Choose Follow with invite. Compare the full fingerprint with the publisher through a trusted conversation. Follow and check that the post has no reply field.",
    325,
)
numbered(
    4,
    42,
    555,
    "Link a second reader",
    "Transfer the encrypted packet and its code separately within ten minutes. Both devices share one subscription. The receiving device verifies the latest signed event.",
    325,
)
label("Invitation preview", 479, 643, 8.5, "b", muted, "center")
note(
    660,
    "A private invitation can still be forwarded",
    "Anyone who receives a copy can obtain reading keys. Publishing an invitation publicly gives up content confidentiality against anyone who obtains it.",
    67,
)
finish()

page(3, "Disappearing messages", "Set a timer for new posts")
para(
    "Set one minute to 90 days, or leave the timer off. In ordinary Signal chats the receiver’s timer starts on read. Here every reader shares one deadline, even when offline.",
    42,
    140,
    520,
    10.9,
    15,
    bottom=172,
)
box(42, 183, 528, 439, ice, 15)
screen("timer-mobile", 356, 198, 193, 14)
numbered(
    1,
    59,
    223,
    "Choose the duration",
    "Open Channel details, then Disappearing messages. For three days, choose Custom time, enter 3, select Days and save the timer.",
    269,
)
numbered(
    2,
    59,
    318,
    "Publish an update",
    "The timer starts when you press Publish, including offline. The post shows a deadline in local time. Turning the timer off affects only new posts.",
    269,
)
numbered(
    3,
    59,
    420,
    "Remove the encrypted body",
    "The ledger stops returning the encrypted text at the signed deadline. Active readers clear it locally. A locked device removes it on the next unlock.",
    269,
)
numbered(
    4,
    59,
    522,
    "Keep later posts readable",
    "A small signed header lets a returning reader verify the position and continue to later messages without downloading the expired text.",
    269,
)
para(
    "One post expired while WebKit was offline and the desktop reader was closed. On return, both showed only the earlier and later posts.",
    42,
    639,
    520,
    10.1,
    14,
    bottom=673,
)
note(
    667,
    "Limits of automatic deletion",
    "People can copy posts. Clocks, suspended apps, old backups and retained ciphertext can outlast the timer. The deadline is visible to the service.",
    66,
)
finish()

page(4, "Expiry checks", "After the deadline")
para(
    "A reader can verify the order of a broadcast even after the text has gone. These local checks cover different copies of a disappearing post.",
    42,
    140,
    518,
    10.7,
    15,
    bottom=172,
)
box(42, 185, 528, 126, ice, 13)
label("VERIFIED HISTORY AFTER CATCH-UP", 60, 209, 8.8, "b", blue)
for index, (title, status) in enumerate(
    [
        ("First post", "Text visible · 3-day timer"),
        ("Second post", "Expired · header only"),
        ("Later post", "Text visible"),
    ]
):
    x = 60 + index * 168
    retained = index != 1
    box(x, 224, 155, 65, white if retained else light, 9, line)
    label(title, x + 12, 248, 10.4, "b", ink if retained else muted)
    label(status, x + 12, 270, 9.1, "r", green if retained else muted)
elapsed = evidence("elapsed-timers")["elapsedTimers"]
assert elapsed["timerSeconds"] == 28800 and elapsed["observedSeconds"] >= 28800
assert elapsed["refreshes"] == 193 and elapsed["utcCredentialWindows"] >= 32
assert elapsed["visiblePostsAfterCatchUp"] == [0, 2]
assert elapsed["linkedRenewalRejectedAfterDeparture"] and elapsed["noExpiredBodyOnWire"]
checks = [
    (
        "Eight hours on the clock",
        "A reader completed 193 refreshes over TLS. The expired body was absent from the reply. An offline reader verified the next post, and a linked reader that left could no longer renew.",
    ),
    (
        "Custom day settings",
        "Sixteen offline unlocks checked deadlines at 1, 3, 28 and 90 days. The browser clocks simulated New York and Auckland across opposite daylight-saving changes.",
    ),
    (
        "While locked",
        "Chromium, WebKit and Electron locked after inactivity. During 186 seconds of observation the locked clients made no channel requests. A locked vault is pruned on its next successful unlock.",
    ),
    (
        "Restoring a backup",
        "An earlier snapshot of five million subscriptions still held two encrypted bodies. Offline preparation removed the expired body from a new copy. The original backup was unchanged.",
    ),
]
for j, (title, copy) in enumerate(checks):
    y = 345 + 71 * j
    label(title, 42, y, 10.3, "b")
    para(copy, 212, y, 356, 9.55, 13.0, bottom=y + 54)
    if j < 3:
        rule(42, y + 50, 570)
note(
    635,
    "What to verify on phones",
    "Confirm behavior during suspension, device lock, clock changes and backup restoration. The elapsed test used client code without a phone UI. See docs/DISAPPEARING.md for the scenarios and their limits.",
    91,
)
finish()

page(5, "Trust boundaries", "Who can see what")
para(
    "Signal’s Sender Key implementation encrypts the post on the publisher’s device. The invitation supplies the key checkpoint and the publisher fingerprint.",
    42,
    140,
    518,
    10.7,
    15,
    bottom=172,
)
box(42, 185, 528, 122, ice, 13)
centers = [110, 239, 369, 501]
for i, (x, head, sub) in enumerate(
    zip(
        centers,
        ["Client", "Relay", "Gateway", "Ledger"],
        ["encrypts locally", "sees network IP", "checks proof", "stores ciphertext"],
        strict=True,
    )
):
    box(x - 17, 202, 34, 34, blue if i in [0, 2] else ink, 17)
    label("0" + str(i + 1), x, 224, 10.2, "b", white, "center")
    if i < 3:
        rule(x + 23, 219, centers[i + 1] - 23, "#93B1E8")
        label("›", centers[i + 1] - 27, 223, 13, "b", blue, "center")
    label(head, x, 257, 10.7, "b", ink, "center")
    label(sub, x, 275, 8.4, "r", muted, "center")
label(
    "Application traffic uses Oblivious HTTP. The private ledger link can use mutual TLS 1.3.",
    306,
    294,
    8.35,
    "r",
    muted,
    "center",
)
rows = [
    (
        "Publisher and readers",
        "The publisher sees a count. Followers receive signed, ordered posts. Neither side gets a list of followers, read receipts, phone numbers or contact uploads.",
    ),
    (
        "Independent relay",
        "The ingress sees the source address, timing and request size. The inner command stays encrypted to the pinned gateway. One operator controlling both hops could correlate them.",
    ),
    (
        "Gateway and ledger",
        "The service sees a channel key, a pseudonymous ticket at renewal, page positions and traffic patterns. Page reads use fresh Signal zkcredential proofs. Issuance and timing may still link activity.",
    ),
    (
        "Device and vault",
        "One encrypted snapshot saves the ratchet, pending post and local history together. A failed send retries the same ciphertext. Losing the only publishing device can permanently end a channel.",
    ),
]
for j, (title, copy) in enumerate(rows):
    y = 344 + 71 * j
    label(title, 42, y, 11, "b")
    para(copy, 215, y, 353, 9.6, 13.45, bottom=y + 54)
    if j < 3:
        rule(42, y + 46, 570)
note(
    630,
    "Privacy parity is unproven",
    "Resetting invitations blocks new admissions under the old code. It cannot revoke existing reading keys. Compromise recovery, account binding and independent protocol review remain release gates.",
    94,
)
finish()

page(6, "Verification", "What five million means")
para(
    "The database enforces a ceiling of five million active credentials in one channel. Linked devices can share a slot, and one person can acquire multiple credentials.",
    42,
    140,
    520,
    10.7,
    15,
    bottom=169,
)
box(42, 183, 528, 86, light, 13)
label("5,000,000", 60, 224, 25, "b", blue)
label("stored memberships", 60, 249, 9.6, "r", muted)
label("5,000,001", 323, 224, 25, "b", ink)
label("next admission refused", 323, 249, 9.6, "r", muted)
race = (
    "Eight concurrent requests for the final slot produced one winner. "
    if cap.get("winners") == 1
    else ""
)
tests = [
    (
        "Capacity and recovery",
        race
        + "The limit survived restart. On a verified backup, 4,096 expired slots were reclaimed and filled again.",
    ),
    (
        "One stored message",
        delivery,
    ),
    (
        "Network behavior",
        "After one post expired and the gateway restarted, 2,048 local readers verified the retained header and 6,144 later deliveries. Up to 32 clients ran at once.",
    ),
    (
        "Four hours at the limit",
        "With 4,999,952 preloaded subscriptions, 48 readers joined over TLS. They checked 1,056 deliveries across 22 posts. A queued post survived a gateway outage without duplication.",
    ),
]
for j, (head, copy) in enumerate(tests):
    y = 310 + 80 * j
    label(head, 42, y, 11.2, "b")
    para(copy, 214, y, 352, 9.65, 13.4, bottom=y + 56)
    if j < 3:
        rule(42, y + 58, 570)
label("Evidence files", 42, 624, 10.5, "b")
label("Source/evidence/", 214, 624, 9.6, "m", blue)
label("verified.json   verified-ohttp.json   verification-attempts.json", 214, 641, 8.6, "m", muted)
note(
    660,
    "What is still unknown",
    "Five million simultaneous devices, real cellular networks, sustained join churn, battery use, multi-region durability and production tail latency remain unmeasured.",
    67,
)
finish()

page(7, "Service planning", "Traffic when credentials renew")
para(
    "For planning, assume five million active devices, one thread each and a refresh every 150 seconds. Readers start at evenly staggered times. Each renews on its first read after a UTC quarter hour.",
    42,
    140,
    521,
    10.6,
    14.7,
    bottom=172,
)
traffic = evidence("traffic")
assert traffic["credentialSeconds"] == 900 and traffic["shortTextBytes"] == 160
measured = traffic["measurements"]


def pair(name):
    return sum(measured[name][k] for k in ("request", "response"))


rate = cap["slots"] / 150
extra = cap["slots"] / 900
response_pair = (4 * pair("empty") + pair("timed")) / 5
normal = rate * response_pair / 1000000
early = normal + rate * pair("issue") / 1000000
mean = normal + extra * pair("issue") / 1000000
assert [round(n, 2) for n in (normal, early, mean)] == [97.08, 173.68, 109.85]
box(42, 192, 528, 215, ice, 13)
label("REQUESTS PER SECOND  /  MODELED", 60, 218, 8.6, "b", muted)
label(f"{2 * rate:,.0f}", 60, 253, 21, "b", blue)
label("first 150 seconds", 60, 271, 9, "r", muted)
label(f"{rate:,.0f}", 231, 253, 21, "b", ink)
label("next 750 seconds", 231, 271, 9, "r", muted)
label(f"{rate + extra:,.0f}", 404, 253, 21, "b", ink)
label("15-minute average", 404, 271, 9, "r", muted)
for minute in range(15):
    x = 60 + minute * 33
    box(x, 330, 28, 33, ink, 1.7)
    overlap = max(0, min(60, 150 - minute * 60))
    if overlap:
        height = 33 * overlap / 60
        box(x, 328 - height, 28, height, blue, 1.7)
for x, text, align in [
    (60, "0", "left"),
    (223, "5 min", "center"),
    (388, "10 min", "center"),
    (550, "15 min", "right"),
]:
    label(text, x, 383, 8.8, "r", muted, align)
box(42, 426, 10, 10, ink, 2)
label("Page reads", 59, 435, 9.4, "b", ink)
box(152, 426, 10, 10, blue, 2)
label("Credential requests", 169, 435, 9.4, "b", ink)
label("One bar per minute", 570, 435, 9.2, "r", muted, "right")
para(
    "If one in five reads returns a 160-byte disappearing post and the rest return empty pages, the measured encrypted body sizes give these rates on one network hop.",
    42,
    467,
    520,
    10.35,
    14.5,
    bottom=499,
)
for j, (name, value) in enumerate(
    [
        ("First 150 seconds", early),
        ("Next 750 seconds", normal),
        ("Average over all 15 minutes", mean),
    ]
):
    y = 521 + j * 29
    rule(42, y - 17, 570)
    label(name, 42, y, 10.2, "b", ink)
    label(f"{value:.2f} MB/s", 570, y, 10.5, "b", blue, "right")
para(
    "Includes requests and replies. The relay forwards these bodies on a second hop. Add transport overhead, retries and reconnects. Real devices do not start at evenly spaced times.",
    42,
    610,
    521,
    9.65,
    13.4,
    bottom=644,
)
note(
    659,
    "Change the assumptions",
    "Open Delivery-calculator.html locally to vary the device count, polling interval, page size and opening wave. These estimates describe demand. Production capacity needs a separate test.",
    70,
)
finish()

page(8, "Readiness", "What remains before launch")
para(
    "Each client patch applies to a pinned Signal revision. The service is separate. No live Signal account credentials, production API keys or production build signatures are included.",
    42,
    140,
    523,
    10.7,
    15,
    bottom=172,
)
label("AREA", 42, 203, 8.6, "b", blue)
label("VERIFIED HERE", 159, 203, 8.6, "b", blue)
label("RELEASE WORK", 366, 203, 8.6, "b", blue)
rule(42, 217, 570)
rows = [
    (
        "Android",
        "Built five patched debug APKs. Passed 54 simulated checks. Two software emulators lost the WebView renderer.",
        "Resolve renderer failures. Test real devices, signing, screen lock, accessibility and updates.",
    ),
    (
        "iPhone and iPad",
        "Ran the lock policy in Swift on Linux. Checked Xcode project structure, syntax and client flow in Linux WebKit.",
        "Build and sign with Xcode. Verify storage, linking, keyboard and privacy on Apple devices.",
    ),
    (
        "Desktop",
        "Ran the patched Linux app twice offline. Tested posting, expiry, unlinking and account replacement with mock accounts.",
        "Validate native dependencies, updates, menus and signing on Windows, macOS and Linux.",
    ),
    (
        "Service",
        "Checked TLS delivery, the active ticket cap, lost replies and recovery from a verified backup.",
        "Investigate HTTP resets and Node.js aborts. Repeat load and recovery tests on separate hosts.",
    ),
]
for j, (name, done, todo) in enumerate(rows):
    y = 243 + 78 * j
    label(name, 42, y, 10.7, "b")
    para(done, 159, y, 185, 9.35, 13.35, bottom=y + 57)
    para(todo, 366, y, 200, 9.35, 13.35, bottom=y + 57)
    rule(42, y + 55, 570)
label("A review sequence", 42, 568, 14.2, "b")
para(
    "Start with the invitation and credential model. Next, agree on account lifecycle, abuse controls and the recovery path for a lost publisher. Only then stage a device pilot with synthetic accounts and independently operated network hops.",
    42,
    592,
    515,
    10.25,
    14.5,
    bottom=642,
)
note(
    657,
    "Where to start",
    "Open START-HERE.md in the ZIP or README.md in the repository. The docs folder includes the privacy analysis, setup instructions, test methods and release checklist.",
    70,
)
finish()
c.save()
