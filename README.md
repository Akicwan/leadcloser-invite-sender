# LeadCloser invite sender

A page that runs on your own PC (http://localhost:8179) and sends the LeadCloser tester invite to a list of businesses, one email at a time, from **your own mailbox**. It works through your webmail (Roundcube) in a Chrome window that you log in to yourself, so the tool never sees your password.

It does exactly what you would do by hand:
1. Open the invite in your inbox.
2. Choose More > **Edit as new**.
3. Put one business in To.
4. Replace the name placeholder.
5. Set priority to Highest.
6. Send.

## What it does

- **Sends one email per business.** It starts from the invite in your inbox and puts the business's name in the greeting. Send one at a time, or in batches with a random gap between emails (1–2 minutes by default) and a daily limit.
- **Checks every email before it goes:** From, To (that one business only, no Cc or Bcc), subject, priority, greeting and header picture. If anything is wrong, it refuses to send.
- **Never emails anyone twice.** Every send is logged. If the webmail doesn't clearly confirm a send, the tool looks in your Sent folder before deciding, and asks you when it can't tell.
- **Reads the replies** in your Inbox and spam folder. A clear "no thanks" is marked **No thanks** and never emailed again. Other replies are marked **Replied** for you to read. Undelivered emails are marked **Bounced**.
- **Builds your list your way:** import a CSV (or paste from Excel or Google Sheets), or add one business at a time with **+ Add firm**.
- **Stays on your PC.** The page only answers on your own computer, the tool never sees your webmail password, and your list and log are never uploaded.

It needs no AI service and no account other than your webmail.

## What you need

- Windows with **Google Chrome**
- **Node.js** (LTS) from https://nodejs.org
- A mailbox on the company webmail, with **the invite email sitting in your inbox**. Ask CY to send you your version.

## Set up (once)

1. Download this repo: **Code > Download ZIP**, then unzip it to a folder that stays put, e.g. `Documents\leadcloser-invite-sender`. If you use git, `git clone` works too.
2. Double-click **setup.cmd**. It installs what's needed, creates `config.json` and puts **LeadCloser Invite Sender** on your Desktop.
3. Open `config.json` in Notepad and set:

| Setting | What to put |
|---|---|
| `sender` | Your mailbox, e.g. `name@getleadcloser.app`. Every send is refused unless From matches it. |
| `invite.subject` | The invite's subject, **copied exactly** from your inbox. The tool finds the invite by this. |
| `invite.placeholder` | The name placeholder in your invite, e.g. `[Firm name]`, `[Clinic name]` or `[Agency name]`. |
| `invite.greeting` | The greeting line with `{name}` where the name goes, e.g. `Hi {name} team,`. Used to check the name went in. |
| `invite.label` | A short title for the page, e.g. `Real estate`. |
| `footerLine` | The footer sentence about where you found the address, exactly as it is in the invite. |

Leave the rest as they are unless you know you need to change them.

## Use it

1. Double-click **LeadCloser Invite Sender** on your Desktop. A small window opens: keep it open while sending. Your browser opens the page.
2. Top right shows whether the webmail is logged in. If not, press **Open webmail** and log in in the Chrome window that opens. You can minimize that window afterwards.
3. **Import CSV…** your list. Columns:
   - `firm`: the name used in the greeting
   - `email`
   - `footer` (optional): replaces the footer line for that business
   - `note` (optional)
   - `test` (optional): `yes` marks your own test inbox

   See `contacts.example.csv`. You can paste straight from Excel or Google Sheets.

   To add a single business, press **+ Add firm** instead: firm name, email, and optionally a note and footer line. It refuses an address already on the list or one that said "no thanks". It also refuses anyone at a company where someone said "no thanks". Another address at a company already on the list (for example after a bounce) asks you first.
4. Press **Check** on a row to see the exact email it would send. Nothing is sent.
5. Send your **test row** first and look at it in your own inbox.
6. Then **Send** one business, or **Start batch** to send the next N, one every 60–120 seconds. Both ask you to confirm the list first.

### Replies

The **Replies** section reads your Inbox and spam folder for replies from the businesses you emailed. It never opens, moves or marks an email as read, and never sends anything.

- A short, clear "no thanks" (English, Malay or Chinese) is marked **No thanks** by itself. They are never emailed again.
- Any other reply is marked **Replied**, with its first lines shown. Read it yourself: it may be a question or interest. A reply that says "no thanks" but also asks something is left for you too.
- An email that came back undelivered is marked **Bounced**, with the reason.

It checks every 30 minutes while the tool is open (change or turn this off on the page), never during a batch. Press **Check replies now** to check at once. If someone is marked No thanks by mistake, press **Undo no thanks** on their row. You can also press **No thanks** yourself on any row.

### Checked before every send

It refuses to send if any of these is wrong:

- **From:** your mailbox.
- **To:** that one business only, with Cc and Bcc empty. "Edit as new" keeps the invite's original To, and the tool clears it.
- **Subject:** the invite's subject.
- **Priority:** Highest.
- **Greeting:** contains the name, with no placeholder left.
- **Picture:** the header picture is present.

It also blocks anyone already sent to, anyone marked "no thanks" or bounced, and anything over the daily limit (30 by default; change it on the page). A batch stops at the first problem.

If a send times out without a "sent" message, that row shows **Check Sent folder**. Look in your Sent folder, then press **It was sent** or **It wasn't sent**.

### Why the wait between emails

New senders who send many emails in seconds end up in spam, and the mail host limits how many a mailbox can send per hour. Spacing them a minute or two apart, at random, keeps your invites in inboxes. Keep about 1–2 minutes for the first few days.

## Your data stays on your PC

These are created on your PC and are **never** uploaded. `.gitignore` excludes them:

| File | What |
|---|---|
| `data/contacts.json` | Your list |
| `data/log.jsonl` | Every check and send. **Don't delete it**: it's what prevents double sends. |
| `data/no-thanks.json` | People who opted out |
| `data/replies.json` | Replies already read, and how each was labelled |
| `data/previews/` | A copy of each email as sent; open it from "view email" under Activity |
| `chrome-profile/` | The Chrome window's login. **Never share this folder.** |
| `config.json` | Your settings |

## Updating

Download the new version and copy your `config.json` and `data` folder into it. With git, just `git pull`. Then start it as usual: it installs anything new by itself.

Times on the page are Malaysia time. Roundcube may show another time zone: set yours in Roundcube under Settings > Preferences > User Interface > Time zone.
