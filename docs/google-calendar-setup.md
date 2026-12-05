# Google Calendar setup

PADE's Google Calendar connection is optional and uses an OAuth client of your
own, so no client id or secret ships with PADE. The steps below make it once, in
the Google Cloud project `pade-ade` (display name PADE), which already has the
Google Calendar API enabled.

Never commit the client id or secret to a repository.

## 1. Consent screen

In the [Google Cloud console](https://console.cloud.google.com/), pick the
project `pade-ade`.

1. Open **Google Auth platform > Branding**. If it says the platform is not
   configured, click **Get Started**.
2. **App information:** app name `PADE`, and your support email.
3. **Audience:** **External**.
4. **Contact information:** your email, then accept the user data policy and
   click **Create**.
5. Open **Data Access > Add or Remove Scopes**, add
   `https://www.googleapis.com/auth/calendar.freebusy` and save. PADE asks for
   no other scope.

## 2. Publish to production

Open **Google Auth platform > Audience** and click **Publish app**, so the
publishing status reads **In production**.

Don't skip this: while an External app is in **Testing**, its refresh token
expires after 7 days and PADE would ask you to connect again every week
([Google's rule](https://developers.google.com/identity/protocols/oauth2#expiration)).

An unverified app that asks for a sensitive scope shows a "Google hasn't
verified this app" screen at sign-in and is limited to 100 users
([details](https://support.google.com/cloud/answer/15549945)). For your own use
that is fine: choose **Advanced**, then continue to PADE. Verification is not
needed.

## 3. Desktop client

1. Open **Google Auth platform > Clients > Create Client**.
2. **Application type:** **Desktop app**. Name it `PADE`.
3. Click **Create** and copy the client ID and client secret right away: Google
   shows the secret only when the client is made
   ([details](https://support.google.com/cloud/answer/15549257)). If you miss
   it, add a new secret to the client.

A client that goes unused for six months is deleted by Google, after an email.

## 4. Put them in PADE's `.env`

Open `%APPDATA%\pade\.env` (paste that path into Explorer or an editor; create
the file if it isn't there) and fill in the two keys:

```ini
PADE_GOOGLE_CLIENT_ID=
PADE_GOOGLE_CLIENT_SECRET=
```

Save it. PADE reads the file again when the card is shown and when you press
**Connect**, so no restart is needed. Values may be quoted, and `#` starts a
comment. Only these two keys are read.

A debug build also takes a `.env` at the repository root, with the one above
winning key by key. `.env.example` there lists the names.

## 5. Connect

In PADE, open the usage panel, and in the **Usage pacing** card find **Google
Calendar** (shown for agents with a weekly limit). It names any key still
missing. Click **Connect** and sign in in the browser. PADE waits five minutes.

PADE keeps only the refresh token, sealed with Windows data protection in
`%LOCALAPPDATA%\pade\google-calendar\`.

**Disconnect** revokes the token at Google and deletes that folder. If Google
can't be reached then, remove PADE at
[myaccount.google.com/connections](https://myaccount.google.com/connections).

## What PADE reads

Only when your primary calendar is busy, from a day back to eight days ahead,
through
[`freeBusy.query`](https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query):
start and end times, never titles, guests or details. The times are kept in
memory only.

PADE syncs on start and connect, every 5 minutes, when the PC wakes, when a busy
time starts or ends, and when you press **Sync now**. After a rate limit it
waits, and says until when.
