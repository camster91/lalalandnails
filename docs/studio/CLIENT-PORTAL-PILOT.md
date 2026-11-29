# La La Land client portal pilot

Approved November 28, 2026. This document defines the staging pilot and its acceptance criteria. Times are local to Toronto.

## Client journey
Preserve the existing booking draft when the client verifies an email magic link, email code or SMS code. Use short-lived, single-use challenges with attempt limits. A trusted personal device can stay signed in for 90 days from verification. Support session revocation and fresh verification for contact changes. Shared studio devices must clear client sessions after check-in. Keep staff sessions separate.

Ask new clients to sign the approved waiver once. Save its exact text, version, signer, timestamp and client ID. Provide a copy. Returning signed clients skip signing on every device. Bianca can confirm a historical client as exempt without fabricating a signature. Manually resolve ambiguous matches. Neither a shared number nor a prior enquiry proves identity.

After booking, invite clients to install a branded PWA. Show request versus confirmation clearly. Provide appointments, repeat booking, waiver, repair cases, replies and notification preferences. Use the approved brand typography, burgundy, ivory and blush, and accessible controls. Design mobile, tablet and desktop states before rollout. Explain push before asking permission. Cache public assets only. Require a live availability check to book. Remove device subscriptions at logout.

## Booking and memberships
Maintain one regular appointment per working day plus one independent 30-minute repair slot at a time set by Bianca. Preserve the $30 deposit policy. Track holds, payments, credits, cancellations and refunds separately from appointment state. Confirm the hold duration, transfer terms and staff cancellation procedure before launch.

Pilot memberships are pay per visit. Public regular bookings remain available. New visitors can join the membership waitlist while signed out and verify contact details to claim their place. Deduplicate entries, preserve join date and match preferred times. Invite one person per opening with an expiring hold. Subscribers receive a standing slot every 21 days with a configurable release deadline. Skip or move one visit without shifting the series. Let Bianca pause or end a series and review closures. Enforce slot ownership atomically across portal and staff bookings.

## Repairs
Completing a visit activates its warranty through the end of the seventh calendar day after the actual service date. Snapshot policy version and deadline per visit. Accept requests even with no availability. Use first contact time for staff-entered cases. Support affected nails, description, optional private photos, replies and scheduling. Cover lifting, chipping and service-related breaks by default. Bianca reviews other damage and confirms any charge before booking. Retain original warranty deadline after repair with a documented staff override. A timely claim remains eligible after expiry. Keep repair slots reserved unless manually released and preserve confirmed durations when settings change.

## Staff CRM and messaging
Extend the existing staff workspace and D1 records. Include a daily schedule, client history, waiver status, deposits, repair queue, membership capacity, waitlist, conversations, staff actions and failed sends. Allow manual booking with the same availability rules. Limit access to client notes and attachments. Establish retention, deletion and restore procedures before release.

Persist business events and outbound jobs atomically before delivery. Use idempotent jobs, bounded retries, authenticated provider callbacks and visible failure states. Configure email sender authentication, replies, bounce processing, Canadian two-way SMS and optional push. Use discreet lock-screen copy. Track channel-specific marketing opt-ins, wording, source, time and withdrawals independently of service messages. Check suppression at dispatch. Provide campaign templates, audience previews, test sends, scheduling, cancellation and linked booking reports. Keep marketing automation paused during the pilot.

## Delivery sequence and sign-off
1. Inventory actual tables, routes, identity records and provider capabilities. Rehearse additive migrations and restore on isolated preview data.
2. Implement identity, one-time waiver, staff lookup and preserved booking draft. Verify returning and historical clients across two devices.
3. Implement independent repair capacity, warranty case handling, subscription series and invite-only waitlist admission. Surface displaced clients on closure.
4. Implement the branded PWA, staff communications and consent-aware campaign controls. Test with approved recipients and isolated credentials.
5. Exercise first booking through completion, second-device repeat booking, waitlist invitation, 21-day recurrence and a day-seven repair booked for day eight. Race two clients for one slot. Simulate email failure, duplicate callbacks, opt-out after scheduling and failed push. Verify one booking per slot and one client-visible confirmation.
6. Test keyboard navigation, labels, focus, screen-reader feedback, real iPhone and Android install and notification flows, offline handling and shared-device logout. Rehearse rollback and outbound pause. Record evidence before release.

Final waiver wording, minor-client handling, insurer review, provider charges and production rollout require specific decisions against actual copy, costs and release evidence. No live campaign is part of the staging pilot.

### CRM email delivery and event setup

The existing Cloudflare email binding handles pilot sign-in. For CRM email with inbound replies and verifiable provider bounce events, the Worker also supports Postmark. Set POSTMARK_SERVER_TOKEN, STUDIO_REPLY_TO (the configured inbound address or forwarding alias), and STUDIO_EMAIL_WEBHOOK_SECRET on the isolated pilot Worker. Set POSTMARK_BROADCAST_STREAM for campaigns. Use the same sender identity and pilot recipient allowlist as the delivery queue. Enable a provider account or paid sends only after approval.

Configure the inbound webhook at /api/client/email-events?kind=inbound and the bounce webhook at /api/client/email-events?kind=bounce. Each uses HTTP Basic authentication with username studio and password STUDIO_EMAIL_WEBHOOK_SECRET. Deliver through HTTPS. Keep these credentials out of source control. Replies from recognised client email addresses appear in the staff conversation list. Unknown senders are ignored. Bounce events are correlated to the recipient and outbound message. A provider-marked inactive address is suppressed on subsequent CRM email dispatches. Transactional sign-in and SMS have separate configuration.
