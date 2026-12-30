# Setup guide for coding agents

You are connecting Managr to a project that already makes videos. Managr takes finished MP4, MOV or WebM files, writes the copy, and posts to the user's YouTube and TikTok channels.

You are done when Managr is running, `doctor` succeeds, and the user's project sends each finished video to Managr by itself.

`MANAGR` below means the absolute path of the folder holding this file. The user's project is the folder they were working in; if that is this folder, ask where their videos are made.

## Rules

- **Sending can publish.** On a channel with `"mode": "auto"`, a sent video is posted without anyone looking at it. Never send a test video without the user's yes.
- The user chooses the password, signs in, and connects channels. Do not do these for them.
- Never print, commit or copy API keys. The command line tool keeps its key outside the project. Ask the user to put other keys in `MANAGR/.env` themselves.
- Keep the user's workflow. Add one step after a video is finished; do not restructure what is there.
- Do not switch channels to automatic or public.

## 1. Look at the project

Read its instruction files, scripts, scheduled jobs and output folders. Work out:

- what command or code finishes a video, and where the file lands
- what is known about each video at that point: script, prompt, title, job ID
- whether it runs on this computer, in a container, or on another machine

Ask only what the files do not answer.

## 2. Install and start Managr

Already running? Run `node MANAGR/src/cli.mjs doctor`. If it succeeds, go to step 4.

Needs Node 22 or newer and ffmpeg. In `MANAGR`:

```
npm install
npm run setup
```

Setup is safe to repeat. It creates `.env`, checks ffmpeg, and saves a key for the command line tool. If port 4000 is taken, change `PORT` and `PUBLIC_URL` in `.env` **before** running it.

Then run `npm start` as a process that outlives your session. Use what the user already has, such as systemd, pm2, launchd or tmux. Ask before installing a system service.

**Docker or another machine:** follow the README to start it. The user then creates a key under Sources and runs this in their own terminal, pasting the key when asked:

```
node MANAGR/src/cli.mjs connect https://their-managr-address
```

Where only environment variables work, such as CI, set `MANAGR_URL` and `MANAGR_KEY` as secrets.

## 3. Hand over to the user

Give them the address and the `Setup code:` line from the server's output, then ask them to:

1. Open the address, enter the code and choose a password.
2. Connect a channel under Channels. The README's "Connect channels" section covers the Google and TikTok apps.
3. Optional: add `ANTHROPIC_API_KEY` to `MANAGR/.env` for automatic titles and descriptions, and `TRANSCRIBE_URL` for subtitles, then restart. Without the first, posts wait for the user to write the copy, unless the project sends its own.

You can do step 4 while they do this.

## 4. Add the sending step

Pick the first that fits:

| The project | Use |
| --- | --- |
| Runs commands on this computer | The command line tool |
| Is an app or service, or runs elsewhere | `POST /api/v1/videos`, described in the README |
| Is a tool you cannot change, but it saves to a folder | Set `INBOX_DIR` in `MANAGR/.env` to that folder and restart. **Every video already in it is sent too**, so check first |

```
node MANAGR/src/cli.mjs send out/video.mp4 \
  --context-file out/script.txt \
  --external-id "job-123"
```

- Send only when the file is completely written, and only final versions.
- Pass what the project knows as context: the script, prompt or summary. Better context gives better copy.
- If the project already writes titles and descriptions, pass `--title` and `--description`; Managr then uses those.
- Use a stable `--external-id`, such as the job ID, so a retry never posts twice.
- A nonzero exit means the video was not accepted. Report it, and keep the video file.

`--help` lists every option. Output is JSON; keep `id` to look up links later with `status ID`.

If a coding agent makes the videos rather than a script, add this to the instruction file it already reads (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursor/rules/` and so on), with the real path and context source filled in. Add to the file; do not replace it.

```
## Publishing
When a video is final and the user wants it published, send it once:
`node MANAGR/src/cli.mjs send FILE --context "what happens in it" --external-id UNIQUE_ID`
This can post publicly. Do not send drafts or tests.
```

## 5. Check it

1. `node MANAGR/src/cli.mjs doctor` prints `"ok": true` and the channels. An empty list means none is connected yet; videos sent now get no posts.
2. Run the project's own tests or a dry run, without sending anything.
3. Offer to send one real video. Say which channels would get it and whether each is `review` or `auto`. After a yes, send it and run `status ID` until the posts leave `writing`.

Finish by telling the user what you changed, how Managr is kept running, and what is still waiting for them.
