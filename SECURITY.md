# Security status

This is an independent release candidate for engineering review. It is not an official Signal client, Signal service or approved protocol. Review and test with synthetic conversations. Avoid real account credentials, identifying channel names and sensitive broadcasts.

## Reporting a concern

Use a private reporting option on the repository's Security tab if one is available. Otherwise open an issue asking for a confidential contact without describing sensitive details. In either case omit all real invitations, transfer packets, device codes, login credentials, passphrases, phone numbers, service keys, database rows and traffic captures. Include the revision, platform, affected feature and expected behavior. A reproduction using disposable local data is useful.

Report problems in this project's additions here. Follow the original project's disclosure process for issues specific to an upstream dependency. Do not test against Signal, public endpoints or other people's channels.

## What the code protects

The [privacy review](docs/PRIVACY.md) describes the invitation model, signing, Sender Keys, private read credentials, device linking, contact information, data retention and service-visible metadata. [Disappearing messages](docs/DISAPPEARING.md) explains erasure limits. [Operations](docs/OPERATIONS.md) covers secret handling, storage, recovery and incident response.

Anyone with an invitation may obtain reading keys. Anyone with a local passphrase and the vault can act as that device. Sharing a transfer packet with its code copies a subscription. Never make an invitation public for a confidential broadcast. A channel publisher does not receive a membership list or read receipts.

There has been no independent application or protocol audit. Current limits and the tests still needed before release are in [RELEASE.md](docs/RELEASE.md). No production security response time or service availability is promised.
