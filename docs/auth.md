# Web sign-in rules

The rules every change to the web client's sign-in, sign-out and session code
must keep. Tests that pin a rule say so in their name ("see docs/auth.md I2").

The client keeps one auth record per browser, shared by every tab. Each write
to it gets a higher revision. An **account generation** starts with each
accepted sign-in and lasts while the same account stays signed in: a renewed
expiry, a verified user id or a new bearer the server confirmed for the same
user keep it, and anything else (a sign-out, a sign-in as anyone, even the
same user) starts a new one. Before the first record exists, a tab may already
be using an older build's bearer: a first record that takes over that same
bearer keeps the work started with it.

## I1. Sign-out is final

After a sign-out, a session that ended elsewhere, or an expired session,
nothing brings the old session back: not the auth library's token sync, a
fresh app token, another tab's write, or a page restored from the back-forward
cache. Only a new sign-in that the user started after the sign-out, with a
bearer that was not refused, signs the browser in again. The old bearer is
refused before storage is cleared.

## I2. Work belongs to its account generation

Every request, retry, upload, media pass request, cooldown and socket
reconnect belongs to the generation that was current when it started. When the
generation changes, the work is dropped and never sent again under the new
one, even when the new generation is the same user. A new bearer is not taken
as the same account until the server has confirmed its user.

## I3. Expiry is checked, and an outage is not a sign-out

A known session expiry schedules one bounded session check at that time, moved
when the expiry is renewed. A network failure or server error leaves the
session unverified; it never signs the browser out. Waking, coming back online
and a restored page check the session again before cached chat is shown or a
socket starts again.

## I4. Every wait has an end

Waiting for the record's lock, a sign-in return's code exchange, a fresh app
token and a media pass is bounded by the client itself, whatever the auth
library does. A wait that runs out releases what it shared and reads the
record again. The client's own requests (the app token exchange, the sign-out
report, every request tied to the account) keep their own clocks and combine
signals through lib/any-signal, so none depends on `AbortSignal.timeout` or
`AbortSignal.any` existing. Server code may use both.

## I5. A sign-in return belongs to its attempt

A return from the sign-in page is answered only for the attempt that sent the
user there, and only while the generation that attempt started under is still
current. A sign-out or another sign-in meanwhile makes it stale: its answer is
discarded before anything is stored, its code is not spent, and whoever waits
on it learns it failed. The return's time budget starts again when the code is
taken, so code that loads late does not cut the answer short.

## I6. The sign-in page reads one snapshot

The sign-in page decides whether a return is pending, failed or done from one
reading of the address. A failure stays shown for that attempt until a new
sign-in the user starts succeeds, and a failed return never lands in the
previous account.

## I7. Nothing is written before the account is known

No sync, settings write, theme seed or other write runs for a user until that
user is verified for the current generation.

## I8. One record, read before every step

The record is the only source of truth for who is signed in. Only code that
accepts a sign-in, or accepts that the session ended, writes it, and each
write is checked against the revision it read.

- Async work notes the generation when it starts.
- Before it stores anything, answers, refuses, sends again or reconnects, it
  reads the record again from storage, never from memory or from a storage
  event that may not have arrived yet.
- A changed generation means the work is stale: it is dropped, and whoever
  waits on it gets a failure or nothing.
- A sign-out from an older build that was sent before the current sign-in is
  ignored.

## I9. No extra round trips

Sign-in safety adds no network round trip to a cold start, the first data
load, the media pass, sending a message or reconnecting. The user a request
already returns is the proof of identity. A server error or network failure is
"unverified", never a sign-out.

## I10. A deliberate sign-out clears every tab

When a person signs out in any tab of this browser, or in an older build's
tab, every tab drops the chat as soon as the sign-out starts and loads the
sign-in page once it lands. Another device signing this one out is just as
deliberate and clears every tab the same way. The record says why it left
signed-in, so every tab reads the same reason. Only a session that expired,
or that the server refused without saying why, keeps what is on screen
behind a signed-out notice. A sign-out ends the session on the server before
it lands, so a refusal that arrives while one is under way is recorded as
that sign-out. A sign-out whose tab closed or crashed still lands: every tab
that sees it start finishes it after 12 seconds, and a tab that loads into
one finishes it at once.

## Known edges

- **Order of noticing a write.** Writes take a lock where the browser has
  one; reads do not. Another tab can see a write as soon as it lands, while the
  tab that made it is still checking it and telling its own listeners. No tab
  reads a half-written record; tabs can differ only in the order they notice
  changes.
- **A server refusal recorded by the previous release.** It recorded a
  session the server refused as a sign-out, so a tab of this release reads
  that one as a sign-out here and clears too.
- **An older build's bearer with its sign-out also stored.** With no record
  yet, a bearer that an older build left in its own storage is taken over even
  when that build's sign-out notice is stored too. Older builds remove the
  bearer when they sign out, so this needs the two to be out of step.
