<p align="center">
  <img src="public/spiralmaic-logo-horizontal.png" alt="SpiralMAIC" width="520" />
</p>

<p align="center">
  <strong>Learn it. Forget a little. Teach it back. Keep it.</strong>
</p>

<p align="center">
  <a href="https://github.com/YizukiAme/SpiralMAIC/actions/workflows/ci.yml"><img src="https://github.com/YizukiAme/SpiralMAIC/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-4cad66.svg" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README-zh.md">简体中文</a>
</p>

![The SpiralMAIC learning loop](assets/spiralmaic-loop.svg)

## The lesson is over. Your memory isn't.

Most AI classrooms are one-shot: generate a course, finish it, forget where it went.

**SpiralMAIC gives the classroom an afterlife.** It remembers what the course was about,
lets those memories fade naturally, and brings you back when a review would actually help.
Then comes the plot twist: the AI stops teaching. **You take the teacher seat.**

## Your AI classmates are ready to be difficult

In a **Reverse Challenge**, you explain a sparse review deck in your own words. The AI
classmates listen, ask follow-ups, make deliberate mistakes, and request a fresh example.
If things get stuck, an AI assistant can step in—just enough to get the room moving again.

It all happens inside the real classroom player, not in a lonely quiz form or a generic chat box.

> No answer on the slide. No multiple-choice escape hatch. Just you, the idea, and a few
> suspiciously curious AI students.

## It still starts with a proper AI classroom

<table>
  <tr>
    <td width="33%"><img src="assets/slides.gif" alt="AI-generated classroom slides" /></td>
    <td width="33%"><img src="assets/discussion.gif" alt="Multi-agent classroom discussion" /></td>
    <td width="33%"><img src="assets/interactive.gif" alt="Interactive classroom scene" /></td>
  </tr>
  <tr>
    <td align="center"><strong>Ideas become slides</strong></td>
    <td align="center"><strong>Agents join the room</strong></td>
    <td align="center"><strong>Lessons become interactive</strong></td>
  </tr>
</table>

You still get slides, quizzes, interactive scenes, PBL, whiteboard, speech, editing, and
exports. SpiralMAIC simply refuses to let all of that disappear after “Complete.”

## One loop looks like this

1. **Take the course.** Start from a topic, PDF, or other source material.
2. **Come back later.** The course card quietly shifts as estimated recall fades.
3. **Switch seats.** Open Reverse Challenge and teach the review deck back.
4. **Let the room push back.** Questions, misconceptions, transfer examples, and bounded rescue.
5. **See what held up.** Get a report for clarity, doubt resolution, transfer, and correction.
6. **Do the next useful thing.** Review later, replay the room, or spin up a focused study artifact.

## The little things that make the loop work

- **Memory that breathes** — every concept gets its own half-life instead of a blunt course-level checkbox.
- **A real cast** — each classroom carries its own generated students and assistant into the challenge.
- **Evidence, not vibes** — feedback points back to the conversation, passed pages, and factual mistakes.
- **A Study Studio** — make a visual briefing, mind map, study guide, FAQ, flashcards, or quiz.
- **Post-class overtime** — ask one more good question and turn it into a new lesson page.
- **A demo time machine** — fast-forward memory decay without messing up your real learning history.

## Run it

You need Node.js `>= 22.19 < 23`, pnpm 10, PostgreSQL, and one model provider (cloud or local).

```bash
git clone https://github.com/YizukiAme/SpiralMAIC.git
cd SpiralMAIC
corepack enable
pnpm install
cp .env.example .env.local
cp openmaic.example.yml openmaic.yml
pnpm db:up
```

Set the local database URL in `.env.local`:

```env
DATABASE_URL=postgres://openmaic:openmaic-dev@127.0.0.1:5432/openmaic
```

Before starting, put your provider key in `.env.local`:

```env
OPENAI_API_KEY=sk-...
```

In `openmaic.yml`, pick your model under `slots.llm`:

```yaml
providers:
  openai:
    preset: openai
    apiKey: ${OPENAI_API_KEY}
slots:
  llm: openai:gpt-5.5
```

Upgrading an existing installation? Move provider definitions from `server-providers.yml` and the old `*_MODELS`, `DEFAULT_MODEL`, and `MODEL_FALLBACK` variables into `openmaic.yml` or Model Settings. You can still reference secrets from the YAML as `${OPENAI_API_KEY}`. [Provider migration guide](packages/docs/content/docs/configuration.mdx#migrating-from-the-legacy-configuration)

Want more models in the picker? Add them to that provider's `models` list. Server-provided
keys can only use listed models or models assigned to a slot.

Or skip the YAML file and set up model services in the app. Settings now live on the server,
so your next browser gets the same workspace configuration—without carrying API keys in requests.

```bash
pnpm dev
```

Then open [http://localhost:3000](http://localhost:3000), make a classroom, and start the loop.
If this browser has courses or learning records from an older version, SpiralMAIC asks before
copying them to this server. You can choose **Later** and return from Settings. The browser
originals are kept; a partial import can resume without creating duplicate courses.

There are plenty of other options—Gemini, Anthropic, Bedrock, DeepSeek, Qwen, Kimi,
MiniMax, GLM, Xiaomi MiMo, OpenRouter, Ollama, Lemonade, and more. The always-current list
lives in [`openmaic.example.yml`](openmaic.example.yml) and [`.env.example`](.env.example).

**Use your ChatGPT plan (preview).** On a single-user installation, you can use your ChatGPT plan for course generation and classroom conversations. Run SpiralMAIC on macOS, Linux, or Docker with a persistent data volume. Configure PostgreSQL as above and add the following to `.env.local`.

```dotenv
OPENMAIC_CHATGPT_PLAN_ENABLED=true
OWNER_SINGLE_USER=true
OPENMAIC_PUBLISH_ADDRESS=127.0.0.1
```

Run `pnpm dev --hostname 127.0.0.1` or use Docker Compose with its loopback-only port. Open `http://127.0.0.1:3000`, go to **Settings → Model Services → ChatGPT Plan (Preview)** and select **Continue with ChatGPT**. Signing in adds the account’s available models to your choices. Select one as the default or for an individual course stage. If the plan reaches its limit, generation pauses and links to usage settings. For a personal server over SSH, forward the app port and open settings on the forwarded port. Keep this installation reachable only from your machine.

The preview supports streamed text and custom function tools. Image generation and speech use their separately configured services. Manage the grant and its limits in [ChatGPT usage settings](https://chatgpt.com/settings/usage). See [OpenAI's preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) for supported inputs and tools.

Classroom chat and teach-back now run on Pi. Pick a Classroom model with tool calling;
for Gemini, use the native Google provider. Remove the old `NEXT_PUBLIC_PI_CHAT_ENABLED`
switch if you kept it from an earlier setup.

<details>
<summary><strong>Docker, persistence, and production</strong></summary>

Build and run the production app:

```bash
pnpm build
pnpm start
```

By default the web server also runs background jobs. To run them separately from a
source checkout, set `OPENMAIC_RUNTIME_MODE=external` on the web server and run
`pnpm run runtime` in a second terminal in the same directory. Both processes need
the same PostgreSQL database, persistent `data/` directory, instance secret, model
settings and feature flags. The worker reads `.env.local`. Keep it running so
queued lessons can start. To switch back, stop the worker and restart the web
server with `OPENMAIC_RUNTIME_MODE=embedded`.

Or use Docker:

```bash
docker compose up --build
```

Docker Compose includes PostgreSQL by default. The isolated MP4 render service is optional.
Courses generate on the server and keep going when the tab closes; use a long-running Node
process or container. Back up both PostgreSQL and `data/`, including `instance-secret.key`,
which protects saved provider keys. Mount your `openmaic.yml` into the container if using one.
See the [storage guide](packages/@openmaic/storage/README.md) and
[render-service guide](render-service/README.md).

The current server-backed app does not support Vercel's serverless Next.js deployment.
Use a long-running host for generation and learning records.

Shared deployments should set `ACCESS_CODE`. Local instances remain open when it is unset;
when enabled, a verified browser stays signed in for up to seven days before asking again.
See [the v0.4 upgrade guide](UPGRADING-v0.4.md) for compatibility and rollback notes.

For slow networks, Docker builds accept `ALPINE_MIRROR` (an Alpine mirror hostname) and
`NPM_REGISTRY` (a complete npm registry URL):

```sh
ALPINE_MIRROR=mirrors.tuna.tsinghua.edu.cn \
NPM_REGISTRY=https://registry.npmmirror.com \
docker compose up --build
```

Use public mirrors only; Docker may retain build arguments in image metadata.

</details>

<details>
<summary><strong>I want to hack on it</strong></summary>

The Spiral-specific layer is intentionally easy to find:

| Path | What's inside |
| --- | --- |
| `app/classroom/[id]/revisit/` | The Reverse Challenge classroom |
| `components/revisit/` | Review panel, report, Study Studio, artifact viewers |
| `lib/revisit/` | Memory, blueprints, evidence, judging, and formal/Demo storage |
| `lib/overtime/` | Post-class follow-up lessons |
| `eval/revisit-judge/` | Report stability evals |

Useful checks:

```bash
pnpm check
pnpm lint
pnpm typecheck
pnpm typecheck:e2e
pnpm check:i18n-keys
pnpm test
pnpm build
```

</details>

## License

[MIT](LICENSE). SpiralMAIC is based on OpenMAIC; its original notices and attribution are preserved.
