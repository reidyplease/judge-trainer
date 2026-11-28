# Cantavoci Judge Training

Practice judging for the Australasian Guild of Barbershop Judges. Category leaders build sets of YouTube performances; invited judges hear a random 20-second clip of each, once, and give a score out of 100, one thing done well and the most important thing to work on (25 words each). When a set closes, everyone sees the spread of scores; leaders see names and comments and can run a discussion with the presenter view.

The full product specification lives in the "Barbershop Judge Trainer — Product Specification" doc.

## How it's built

| Part | What it is |
|---|---|
| `public/` | The screens: `index.html`, `styles.css`, `app.js`. Plain JavaScript, no build step. |
| `src/` | The server code (a Cloudflare Worker): sign-in, sets, judging, results, the hourly job. |
| `migrations/` | The database design. Cloudflare applies new files here automatically on deploy. |
| `wrangler.toml` | Cloudflare settings: database link, hourly schedule, app name, email sender. |

Hosting: one Cloudflare Worker serves the screens and the API, stores data in a Cloudflare D1 database, and runs an hourly job (closing sets, reminders, re-checking videos). Email goes through Resend.

## One-time setup (about 30 minutes)

### 1. Create the database
1. Cloudflare dashboard → **Storage & Databases → D1 SQL Database → Create**.
2. Name it `judge-trainer`, location **Oceania** if offered. Create.
3. Copy its **Database ID**. Put it in `wrangler.toml` in place of `REPLACE_WITH_D1_DATABASE_ID` (or send it to Claude to do).

### 2. Connect GitHub to Cloudflare
1. Cloudflare dashboard → **Workers & Pages → Create → Import a repository**.
2. Connect GitHub and choose `reidyplease/judge-trainer`.
3. Build settings:
   - Deploy command: `npm run deploy`
   - Leave the build command empty.
4. Deploy. From now on every change pushed to the `main` branch updates the live app by itself.

### 3. Set the app's details
In `wrangler.toml` (Claude can do this):
- `APP_URL` — `https://judges.cantavoci.com`
- `ADMIN_EMAIL` — your email; it becomes administrator the first time you sign in
- `EMAIL_FROM` — `Cantavoci Judge Training <noreply@cantavoci.com>`
- `COOKIE_DOMAIN` — `cantavoci.com`. One Cantavoci login works across all `*.cantavoci.com` apps.
- `DEV_MODE` — only has an effect when running on your own computer (localhost). On a real address it is
  ignored, so sign-in links are never shown on screen in production. Live testing needs email (step 4) set up.

### Cantavoci single login
Each person has an `apps` list (default `judging`). Admins can use every app. Someone signed in to Cantavoci
without `judging` in their list is told they don't have access. When a second Cantavoci app is built,
the sign-in code in `src/auth.js` moves into a shared Cantavoci accounts service; people are identified by
email, so nobody re-registers.

### 4. Email (Resend)
1. Sign up at resend.com (free tier: about 3,000 emails a month).
2. **Domains → Add domain**, enter your domain, and add the DNS records it shows in Cloudflare (DNS tab). This stops emails landing in junk.
3. **API Keys → Create**. Copy the key.
4. Cloudflare → your `judge-trainer` Worker → **Settings → Variables and Secrets → Add** → type *Secret*, name `RESEND_API_KEY`, paste the key.
   The name must be exactly `RESEND_API_KEY` — underscores, not hyphens. With any other name the app quietly logs
   emails instead of sending them (sign-in links never arrive).

### 5. Your web address
Cloudflare → the Worker → **Settings → Domains & Routes → Add → Custom domain**, e.g. `judge.yourdomain.com`.

## First use
1. Open the app and sign in with your `ADMIN_EMAIL`.
2. **Admin** → add each category leader (role *leader*, their category).
3. Leaders sign in, create a set, paste YouTube links, invite judges (mark certified judges), and publish.

## How the scoring works
- Each clip's random start is chosen by the server when the video is added. Nobody, including the leader, sees it until the set closes.
- Benchmark = the median of certified judges' scores for that clip, across every set that used it, once there are at least 5. A judge is never compared with a benchmark that includes their own score, so a certified judge needs 5 *other* certified scores on a clip.
- Judge figures (average gap, lean) appear once 10 of their clips have a benchmark.
- Thresholds, clip length and the word limit can be changed in **Admin → Settings**.

## Local testing (for developers)
```
npm install
npm run dev          # http://localhost:8787
```
Create a `.dev.vars` file with `ADMIN_EMAIL=you@example.com`, `DEV_MODE=true`, and `SKIP_VIDEO_CHECK=true` (skips the YouTube check when offline).

## Known limitations
- iPhones sometimes won't start a video from a button press; the judge is asked to tap the video once.
- The YouTube video ID is visible to a technically minded judge during judging, so blind judging relies on good faith.
- Video length is measured in the leader's browser when adding videos, so leaders should add videos on a computer and keep the page open until it finishes.

## Panel sets (all categories)
A set can be for one category or **All categories (panel)**. In a panel set, judges from every category hear the
same 20-second clips and score through their own category's lens (they see their own category's comment prompts).
Any category leader can manage a panel set. Each score records the category it was judged in, and benchmarks are
worked out per clip **per category**, so Singing, Music and Performance scores are never mixed.

To test locally: `npx wrangler d1 migrations apply DB --local`, then
`npx wrangler dev --local --var DEV_MODE:true --var SKIP_VIDEO_CHECK:true --var APP_URL:http://localhost:8787 --var COOKIE_DOMAIN:`
and in another terminal `node tests/panel-sets.test.mjs`.

## Sign-in codes, home-screen app and Help
- Every sign-in email carries a link **and** a 6-digit code (migration 0003). Either works once, for 15 minutes.
  The code exists for the home-screen app on iPhone, which keeps its own sign-in separate from Safari. Each code
  allows 5 wrong guesses, and at most 5 sign-in emails can be requested per address per hour.
- The app is installable ("Add to Home Screen"): `public/manifest.webmanifest`, icons in `public/icons/`, and a
  small service worker (`public/sw.js`) that only provides an offline page — pages, scores and the API are never cached.
- In-app help: `public/help.html` (judges, leaders, panel sets, install steps), screenshots in `public/help/`.
- Tests: `node tests/signin-codes.test.mjs` (run on a fresh local database — it uses up the admin's hourly sign-in limit).
