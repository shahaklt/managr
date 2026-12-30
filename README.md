# Slipway

Point your video generator at Slipway. It writes the titles, descriptions, tags and subtitles, then posts each video to your YouTube and TikTok channels on schedule.

Slipway does not make videos. It takes finished MP4, MOV or WebM files from any tool.

## Start

You need Node 22 or newer and ffmpeg.

```
cp .env.example .env
npm install
npm start
```

Open the address it prints and enter the setup code from the log. With Docker, use `docker compose up --build` after creating `.env`; on Linux, `data` and `inbox` must be writable by user 1000.

To open Slipway from other devices, put an HTTPS proxy in front and set `PUBLIC_URL` to its address.

Forgot the password? Run `npm run reset-password`, then restart.

## Send videos

**API.** Create a key under Sources, then:

```
curl http://localhost:4000/api/v1/videos \
  -H "Authorization: Bearer YOUR_KEY" \
  -F video=@finished.mp4 \
  -F context="What happens in this video"
```

| Field | Use |
| --- | --- |
| `video` | The file. Required. |
| `context` | Facts the copy should use |
| `title` | Working title |
| `description`, `tags` | With a title and description, Slipway uses your copy instead of writing it |
| `channels` | Channel names or IDs, comma separated. Default: every channel that takes unassigned videos |
| `publish_at` | ISO 8601 time. Default: the channel's next free slot |
| `external_id` | Your own ID. Sending it twice never posts twice |

`GET /api/v1/videos/:id` returns the status and links. `GET /api/v1/channels` lists the channels.

**Folder.** Save files into `INBOX_DIR`. For details, save `clip.json` with the fields above before `clip.mp4`. Slipway copies the files and never changes the originals.

## Connect channels

Each install uses its own developer apps. Slipway shows the redirect address to allow in each one.

- **YouTube:** in Google Cloud, enable YouTube Data API v3 and create a Web OAuth client. Google keeps uploads **private** until your API project passes its [audit](https://support.google.com/youtube/contact/yt_api_form). While the consent screen is in testing, sign-ins expire after 7 days.
- **TikTok:** create an app with Login Kit and the Content Posting API. It needs an HTTPS address. Inbox delivery sends the video to the TikTok app, where you paste the caption and post. Direct posts stay private until TikTok audits the app.

New channels wait for your review, and new YouTube channels post as private. Change both under Channels.

## Automatic copy and subtitles

- `ANTHROPIC_API_KEY` turns on titles, descriptions and tags. Four stills, the transcript and your notes are sent to Claude.
- `TRANSCRIBE_URL` turns on subtitles. The audio is sent to that address. YouTube gets a subtitle track; TikTok's API does not accept one.

Without them, posts wait for you to write the copy, even on automatic channels.

## Data

Everything is in `DATA_DIR`, including channel access tokens. Keep it private and back it up. Run one Slipway per data folder. Each install has one owner.

`npm test` runs the tests.
