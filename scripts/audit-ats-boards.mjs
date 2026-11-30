import { CURATED_ATS_BOARDS } from '../apps/server/dist/discovery/connectors.js';

const USER_AGENT = 'CareerScout-BoardAudit/0.7';

async function checkBoard(board) {
  const url =
    board.provider === 'greenhouse'
      ? `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board.token)}/jobs`
      : board.provider === 'lever'
        ? `https://api.lever.co/v0/postings/${encodeURIComponent(board.token)}?mode=json`
        : `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(board.token)}`;

  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return { ...board, ok: false, status: res.status, total: 0, intern: 0, india: 0, remote: 0 };
    }
    const payload = await res.json();
    const list =
      board.provider === 'lever'
        ? (Array.isArray(payload) ? payload : [])
        : (Array.isArray(payload?.jobs) ? payload.jobs : []);

    let intern = 0;
    let india = 0;
    let remote = 0;

    for (const item of list) {
      const title = String(item.title ?? item.text ?? '');
      const loc = String(item.location?.name ?? item.location ?? item.categories?.location ?? '');
      const blob = `${title} ${loc}`;
      if (/\bintern(?:ship)?\b/iu.test(title)) intern += 1;
      if (/\b(?:india|bengaluru|bangalore|mumbai|delhi|gurgaon|gurugram|hyderabad|pune|chennai|noida)\b/iu.test(blob)) india += 1;
      if (/\bremote\b/iu.test(blob) || item.isRemote === true) remote += 1;
    }

    return { ...board, ok: true, status: res.status, total: list.length, intern, india, remote };
  } catch {
    return { ...board, ok: false, status: 'ERR', total: 0, intern: 0, india: 0, remote: 0 };
  }
}

async function main() {
  console.log(`Auditing ${CURATED_ATS_BOARDS.length} ATS boards live...\n`);
  const results = [];
  const concurrency = 8;

  for (let i = 0; i < CURATED_ATS_BOARDS.length; i += concurrency) {
    const batch = CURATED_ATS_BOARDS.slice(i, i + concurrency);
    const settled = await Promise.all(batch.map(checkBoard));
    results.push(...settled);
  }

  const live = results.filter((r) => r.ok && r.total > 0).sort((a, b) => (b.intern * 10 + b.india) - (a.intern * 10 + a.india));
  const empty = results.filter((r) => r.ok && r.total === 0);
  const dead = results.filter((r) => !r.ok);

  console.log(`LIVE BOARDS (${live.length}):`);
  for (const r of live) {
    console.log(
      `  [OK] ${r.companyName.padEnd(22)} (${r.provider}:${r.token}) -> total: ${String(r.total).padStart(4)} | intern: ${String(r.intern).padStart(3)} | india: ${String(r.india).padStart(3)} | remote: ${String(r.remote).padStart(3)}`,
    );
  }

  if (empty.length > 0) {
    console.log(`\nEMPTY BOARDS (${empty.length} returned HTTP 200 with 0 jobs):`);
    for (const r of empty) console.log(`  [0 ] ${r.companyName} (${r.provider}:${r.token})`);
  }

  if (dead.length > 0) {
    console.log(`\nDEAD / 404 BOARDS (${dead.length} - safe to remove from CURATED_ATS_BOARDS):`);
    for (const r of dead) console.log(`  [${r.status}] ${r.companyName} (${r.provider}:${r.token})`);
  }
}

await main();
