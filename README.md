# CareerScout

**CareerScout** is a local-first AI job discovery, contact verification, and outreach workspace. Everything runs on your own machine—your SQLite database, resumes, profile, and local LLM (via [Ollama](https://ollama.com)) stay private and under your control.

## What It Does

- **Resume-Grounded Profile Hub:** Upload your PDF resume, review extracted education, projects, and skills, and define your target roles, preferred locations, and seniority rules (including strict internship-only filtering).
- **Multi-Source & Overnight Job Discovery:** Scans 40+ verified live Greenhouse, Lever, and Ashby ATS boards alongside RemoteFirstJobs, Remotive, Hacker News *Who Is Hiring*, SimplifyJobs, Arbeitnow, Jobicy, and optional Firecrawl v2 web searches. Supports timed multi-wave overnight runs.
- **Strict Eligibility Filtering:** Filters roles against your target seniority, skills, and location preferences—including double-checked international rules (Work-From-Home from your home country or explicit international relocation support without visa blocks).
- **Verified Current-Employee Contact Discovery:** Finds real hiring managers, founders, recruiters, and engineers via official company sites, verified GitHub organization members, and Firecrawl LinkedIn lookups, while actively rejecting ex-employees, ended tenures, and wrong-company matches.
- **Human-in-the-Loop Outreach & Cover Letters:** Generates tailored, cliché-free cover letters and short referral/application drafts grounded strictly in your verified projects and skills. Nothing is ever sent automatically—drafts stay in **Outreach drafts** until you edit, approve, or reject them into **Reviewed drafts**.
- **Application Pipeline Tracker:** Track saved, preparing, applied, interviewing, offer, and rejected roles in one place.

---

## Prerequisites

Make sure these are installed on your computer before starting:

1. **Node.js (v20 or newer, LTS recommended)** — [Download Node.js](https://nodejs.org/)
2. **Git** — [Download Git](https://git-scm.com/)
3. **Ollama (for local AI)** — [Download Ollama](https://ollama.com/download)
4. **Hardware recommendation:** At least **8 GB RAM** (12–16 GB recommended) and **~4 GB free disk space** for the default local model (`qwen3.5:4b`).

---

## Quick Start

### 1. Clone the Repository

```bash
git clone <YOUR_GITHUB_REPO_URL>
cd career-scout
```

### 2. Install Dependencies & Build Workspaces

```bash
npm install
npm run build
```

### 3. Install the Local AI Model (Ollama)

Pull `qwen3.5:4b` (recommended for laptops—fast on CPU, low RAM footprint, and tuned for CareerScout's verification and drafting prompts):

```bash
ollama pull qwen3.5:4b
```

Verify the model is downloaded:

```bash
ollama list
```

> **Linux note:** Ollama runs as a background `systemd` service. If it isn't running, start it with `sudo systemctl start ollama`. On **Windows/macOS**, just make sure the Ollama desktop app is open in your system tray/menu bar.

### 4. Start CareerScout

**On Linux / macOS (recommended for overnight runs with sleep protection):**

```bash
chmod +x scripts/run-overnight.sh
./scripts/run-overnight.sh
```

**On Windows (or standard development mode on any OS):**

```bash
npm run dev
```

Once both the API server and dashboard finish starting, open your browser and go to:

**http://127.0.0.1:5173**

---

## First-Time Setup Inside the App

1. **Create Your Local Account:** Register on the login screen. All account data is stored locally in `.local-job-agent/career-scout.sqlite`.
2. **Upload Your Resume:** Go through **Onboarding** (or **Resume Studio**) to upload your PDF resume, review the extracted skills, projects, and education, and click approve to save them to your **Profile Hub**.
3. **Set Target Roles & Preferences:** In **Profile Hub**, add your exact target roles (e.g., *Software Engineering Intern*, *Full Stack Developer Intern*), preferred cities/country, and work arrangement preferences.
4. **Configure Local AI & Optional Integrations (`Settings`):**
   - **Local Ollama AI (Recommended):** Keep the default URL (`http://127.0.0.1:11434`), click **Detect local models**, select **`qwen3.5:4b`**, and click **Save Ollama config**.
   - **Firecrawl API Key (Optional, recommended for finding real people):** Create a free account at [firecrawl.dev](https://www.firecrawl.dev/) and paste your API key in Settings. CareerScout uses it to discover startup internships and find verified current founders, managers, and recruiters (reserving 60% of your credit cap for real-people discovery).
   - **GitHub Personal Access Token (Optional):** Add a read-only GitHub token to avoid public GitHub API rate limits when resolving company engineering team members.
   - **SMTP Email Settings (Optional):** Configure SMTP (for example, a Gmail App Password) only if you want CareerScout to send emails *after* you explicitly approve them. Otherwise, you can copy drafts with one click and send them manually.

---

## Running Job Discovery

Open **Research runner** from the sidebar:

- **Quick Scan:** Runs a single fast pass across internship feeds and top live ATS boards (~2–5 minutes). Great for testing your filters.
- **Overnight Run (1–8 hours):** Runs in timed multi-wave passes across all curated ATS boards, public feeds, Firecrawl v2, and a **People-Backfill Pass** for any matched jobs that still lack verified contacts.
  - **Tip for 8–12 GB RAM laptops:** Close heavy apps (VS Code, extra Chrome tabs) before starting an overnight run so `qwen3.5:4b` stays cleanly in RAM without swapping.
  - **Tip for Windows users:** Set your PC sleep timer to **Never** while plugged in (or use Microsoft PowerToys **Awake**) before starting an overnight run.

### Reviewing Results

1. **Discover jobs:** Browse matched roles, check match scores/reasons, open the Job Inspector to generate a tailored **Cover Letter**, or click **Save** / **Apply**.
2. **Outreach drafts:** Review pending referral and outreach messages. Check the verified source proof for each contact, edit if needed, and click **Accept & approve** or **Reject**. If a job doesn't have a verified person yet, click **Find real people** to run a targeted lookup.
3. **Reviewed drafts:** Access all Approved, Sent, and Rejected drafts (and restore any back to pending if needed).
4. **Applications:** Track every role from *Saved* through *Interviewing* and *Offer*.

---

## Useful Maintenance Commands

| Task | Command |
| --- | --- |
| Build all workspaces | `npm run build` |
| Strict TypeScript typecheck | `npm run typecheck` |
| Run automated test suite | `node --test scripts/test-resume-extractor.mjs scripts/test-profile-approval.mjs scripts/test-discovery-engine.mjs scripts/test-cover-letter.mjs` |
| Audit live ATS boards (check 200 vs 404s) | `node scripts/audit-ats-boards.mjs` |
| Unload Ollama model from RAM | `ollama stop qwen3.5:4b` |
| Stop Ollama background service (Linux) | `sudo systemctl stop ollama` |

---

## Privacy & Local Data

- Your SQLite database, uploaded resumes, and saved integration keys live inside `.local-job-agent/` on your machine.
- Never commit `.env` or `.local-job-agent/` to Git—each person running CareerScout should have their own local database and API keys.

---

## Troubleshooting

- **Ollama shows offline in Settings:** Make sure Ollama is running (`ollama ps` or `sudo systemctl start ollama` on Linux) and reachable at `http://127.0.0.1:11434`.
- **Slow local AI responses on CPU:** `qwen3.5:4b` runs on CPU with `think: false` and a 4096-token context window, taking ~15–60 seconds per cover letter or draft on a typical laptop. This is normal for local CPU inference.
- **No real people found for a small startup:** Make sure your Firecrawl API key is saved in **Settings** and has remaining credits. Clicking **Find real people** displays exact lookup diagnostics (resolved domain, LinkedIn hits scanned/rejected, GitHub members, or Firecrawl credit warnings).

---

### Using LM Studio Instead of Ollama

CareerScout automatically detects **LM Studio** (and other OpenAI-compatible local servers like `llama-server` or Jan):

1. Open **LM Studio**, download and load a model (e.g., `Qwen3.5-4B`), and start the **Local Server** on the **Developer** tab (default: `http://127.0.0.1:1234`).
2. In CareerScout, go to **Settings → Local AI (Ollama / LM Studio)**.
3. Set the Server URL to `http://127.0.0.1:1234`, click **Detect local models**, select your loaded model, and save.
