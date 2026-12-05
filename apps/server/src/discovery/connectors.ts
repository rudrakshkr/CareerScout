import type { JobEmploymentType, JobWorkArrangement, RawDiscoveredJob } from './types.js';

const USER_AGENT = 'CareerScout-Local/0.7 (local-first personal job assistant)';

function stripHtml(html: string | null | undefined): string {
  if (!html) return '';
  return html
    .replace(/<br\s*\/?>/giu, '\n')
    .replace(/<\/(?:p|div|li|h[1-6]|tr)>/giu, '\n')
    .replace(/<[^>]*>/gu, ' ')
    .replace(/&nbsp;/giu, ' ')
    .replace(/&amp;/giu, '&')
    .replace(/&lt;/giu, '<')
    .replace(/&gt;/giu, '>')
    .replace(/&quot;/giu, '"')
    .replace(/&#39;|&apos;/giu, "'")
    .replace(/[ \t]+/gu, ' ')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

export function unwrapRedirectUrlSync(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host.includes('google.')) {
      for (const key of ['q', 'url', 'u']) {
        const candidate = parsed.searchParams.get(key);
        if (candidate && /^https?:\/\//iu.test(candidate)) {
          return candidate;
        }
      }
    }
    return parsed.href;
  } catch {
    return trimmed;
  }
}

export async function resolveRedirectUrl(rawUrl: string): Promise<string> {
  const syncUnwrapped = unwrapRedirectUrlSync(rawUrl);
  try {
    const parsed = new URL(syncUnwrapped);
    if (!/google\.[a-z.]+\/(?:goto|url)/iu.test(parsed.href)) {
      return parsed.href;
    }
    const res = await fetch(parsed.href, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(5000),
    });
    const loc = res.headers.get('location');
    if (loc && /^https?:\/\//iu.test(loc) && !/google\.[a-z.]+\/(?:goto|url)/iu.test(loc)) {
      return loc;
    }
  } catch {
    // Keep original if redirect probe fails
  }
  return syncUnwrapped;
}

async function fetchJson<T>(url: string, init: RequestInit = {}, timeoutMs = 15_000): Promise<T | null> {
  try {
    const response = await fetch(url, {
      ...init,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

export interface FirecrawlSearchHit {
  url: string;
  title: string;
  description?: string;
  markdown?: string;
}

export async function firecrawlWebSearch(options: {
  apiKey: string;
  query: string;
  limit?: number;
  tbs?: 'qdr:d' | 'qdr:w' | 'qdr:m';
  includeDomains?: string[];
  excludeDomains?: string[];
}): Promise<{ ok: boolean; hits: FirecrawlSearchHit[]; error: string | null }> {
  const key = options.apiKey.trim();
  if (!key) return { ok: false, hits: [], error: 'Firecrawl API key is not configured.' };

  const body: Record<string, unknown> = {
    query: options.query.slice(0, 490),
    limit: options.limit ?? 8,
  };
  if (options.tbs) body.tbs = options.tbs;
  if (options.includeDomains?.length) body.includeDomains = options.includeDomains;
  if (options.excludeDomains?.length) body.excludeDomains = options.excludeDomains;

  for (const endpoint of ['https://api.firecrawl.dev/v2/search', 'https://api.firecrawl.dev/v1/search']) {
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(25_000),
      });

      if (response.status === 401 || response.status === 403) {
        return { ok: false, hits: [], error: 'Firecrawl rejected the API key (HTTP 401/403).' };
      }
      if (response.status === 402 || response.status === 429) {
        return { ok: false, hits: [], error: 'Firecrawl credit limit or rate limit reached (HTTP 402/429).' };
      }
      if (!response.ok) continue;

      const payload = (await response.json()) as {
        success?: boolean;
        data?: FirecrawlSearchHit[] | { web?: FirecrawlSearchHit[] };
      };

      const rawList = Array.isArray(payload.data)
        ? payload.data
        : Array.isArray(payload.data?.web)
          ? payload.data.web
          : [];

      const hits = rawList
        .filter((item): item is FirecrawlSearchHit => Boolean(item?.url && item?.title))
        .map((item) => ({ ...item, url: unwrapRedirectUrlSync(item.url) }));

      return { ok: true, hits, error: null };
    } catch {
      // Try fallback endpoint
    }
  }
  return { ok: false, hits: [], error: 'Could not reach Firecrawl search API.' };
}

export async function fetchRemoteFirstJobs(internOnly = false): Promise<RawDiscoveredJob[]> {
  type RemoteFirstJob = {
    id?: string;
    url?: string;
    company_name?: string;
    title?: string;
    category?: string;
    seniority?: string;
    description?: string;
    salary_min?: number | null;
    salary_max?: number | null;
    locations?: string[];
    published_at?: string;
  };
  type RemoteFirstResponse = { jobs?: RemoteFirstJob[] };

  const queries = internOnly
    ? ['query=intern&category=software-development', 'query=internship&category=software-development']
    : ['category=software-development&page=0'];

  const jobs: RawDiscoveredJob[] = [];
  const seen = new Set<string>();

  for (const qs of queries) {
    const payload = await fetchJson<RemoteFirstResponse>(`https://remotefirstjobs.com/api/search-jobs?${qs}`, {}, 15_000);
    for (const item of payload?.jobs ?? []) {
      if (!item.url || !item.title || !item.company_name || seen.has(item.url)) continue;
      seen.add(item.url);
      const loc = Array.isArray(item.locations) && item.locations.length > 0
        ? `Remote (${item.locations.join(', ')})`
        : 'Remote (Worldwide)';
      const salary = item.salary_min || item.salary_max
        ? `$${item.salary_min ?? ''}${item.salary_max ? `-$${item.salary_max}` : ''}`.trim()
        : null;
      const postedAt = item.published_at ? new Date(item.published_at) : null;
      const isIntern = /intern/iu.test(`${item.title} ${item.seniority ?? ''}`);

      jobs.push({
        sourceName: 'remotefirstjobs',
        sourceUrl: item.url,
        applyUrl: item.url,
        title: item.title.trim(),
        companyName: item.company_name.trim(),
        locationText: loc,
        salaryText: salary,
        description: stripHtml(item.description).slice(0, 5000),
        postedAt: postedAt && !Number.isNaN(postedAt.getTime()) ? postedAt : null,
        tags: [item.category, item.seniority].filter((t): t is string => Boolean(t)),
        explicitWorkArrangement: 'remote',
        explicitEmploymentType: isIntern ? 'internship' : null,
      });
    }
  }
  return jobs;
}

export async function fetchSimplifyInternships(): Promise<RawDiscoveredJob[]> {
  const urls = [
    'https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/dev/.github/scripts/listings.json',
    'https://raw.githubusercontent.com/SimplifyJobs/Summer2027-Internships/main/.github/scripts/listings.json',
  ];

  type SimplifyListing = {
    company_name?: string;
    title?: string;
    locations?: string[];
    url?: string;
    active?: boolean;
    is_visible?: boolean;
    date_posted?: number;
    date_updated?: number;
    terms?: string[];
    category?: string;
    sponsorship?: string;
  };

  let items: SimplifyListing[] | null = null;
  for (const url of urls) {
    const res = await fetchJson<SimplifyListing[]>(url, {}, 18_000);
    if (Array.isArray(res) && res.length > 0) {
      items = res;
      break;
    }
  }
  if (!items) return [];

  return items
    .filter((item) => item.active !== false && item.is_visible !== false && Boolean(item.url && item.title && item.company_name))
    .sort((a, b) => (b.date_posted ?? b.date_updated ?? 0) - (a.date_posted ?? a.date_updated ?? 0))
    .slice(0, 220)
    .map((item) => {
      const ts = item.date_posted ?? item.date_updated;
      const postedAt = typeof ts === 'number' ? new Date(ts > 1e12 ? ts : ts * 1000) : null;
      const loc = Array.isArray(item.locations) ? item.locations.join(' | ') : null;
      const terms = Array.isArray(item.terms) ? item.terms.join(', ') : '';
      return {
        sourceName: 'simplify_internships',
        sourceUrl: item.url!,
        applyUrl: item.url!,
        title: item.title!.trim(),
        companyName: item.company_name!.trim(),
        locationText: loc || null,
        sponsorshipNote: item.sponsorship ?? null,
        description: [
          terms ? `Internship term: ${terms}.` : null,
          item.category ? `Category: ${item.category}.` : null,
          item.sponsorship ? `Sponsorship: ${item.sponsorship}.` : null,
          loc ? `Locations: ${loc}.` : null,
          'Active tech internship tracked via SimplifyJobs public repository.',
        ].filter(Boolean).join(' '),
        postedAt: postedAt && !Number.isNaN(postedAt.getTime()) ? postedAt : null,
        tags: ['internship', ...(item.terms ?? []), ...(item.category ? [item.category] : [])],
        explicitEmploymentType: 'internship' as JobEmploymentType,
      };
    });
}

export async function fetchRemotiveJobs(searchTerms: string[], internOnly = false): Promise<RawDiscoveredJob[]> {
  const jobs: RawDiscoveredJob[] = [];
  const seen = new Set<string>();
  const queries = internOnly
    ? ['intern', 'internship', ...searchTerms.slice(0, 2)]
    : Array.from(new Set(['software-dev', ...searchTerms.slice(0, 3)]));

  for (const term of queries) {
    const url = term === 'software-dev'
      ? 'https://remotive.com/api/remote-jobs?category=software-dev&limit=80'
      : `https://remotive.com/api/remote-jobs?search=${encodeURIComponent(term)}&limit=50`;
    const payload = await fetchJson<{
      jobs?: Array<{
        id: number;
        url: string;
        title: string;
        company_name: string;
        candidate_required_location?: string;
        salary?: string;
        publication_date?: string;
        description?: string;
        tags?: string[];
      }>;
    }>(url);

    for (const item of payload?.jobs ?? []) {
      if (!item.url || seen.has(item.url)) continue;
      seen.add(item.url);
      const postedAt = item.publication_date ? new Date(item.publication_date) : null;
      jobs.push({
        sourceName: 'remotive',
        sourceUrl: item.url,
        applyUrl: item.url,
        title: item.title,
        companyName: item.company_name,
        locationText: item.candidate_required_location || 'Remote',
        salaryText: item.salary || null,
        description: stripHtml(item.description).slice(0, 5000),
        postedAt: postedAt && !Number.isNaN(postedAt.getTime()) ? postedAt : null,
        tags: item.tags ?? [],
        explicitWorkArrangement: 'remote',
      });
    }
  }
  return jobs;
}

export async function fetchArbeitnowJobs(): Promise<RawDiscoveredJob[]> {
  const jobs: RawDiscoveredJob[] = [];
  for (let page = 1; page <= 2; page += 1) {
    const payload = await fetchJson<{
      data?: Array<{
        slug: string;
        company_name: string;
        title: string;
        description: string;
        remote: boolean;
        url: string;
        tags?: string[];
        location?: string;
        created_at?: number;
      }>;
    }>(`https://www.arbeitnow.com/api/job-board-api?page=${page}`);

    for (const item of payload?.data ?? []) {
      if (!item.url || !item.title || !item.company_name) continue;
      const postedAt = typeof item.created_at === 'number' ? new Date(item.created_at * 1000) : null;
      jobs.push({
        sourceName: 'arbeitnow',
        sourceUrl: item.url,
        applyUrl: item.url,
        title: item.title,
        companyName: item.company_name,
        locationText: item.remote ? `${item.location || 'Europe / Remote'} (Remote)` : item.location || null,
        description: stripHtml(item.description).slice(0, 5000),
        postedAt: postedAt && !Number.isNaN(postedAt.getTime()) ? postedAt : null,
        tags: item.tags ?? [],
        explicitWorkArrangement: item.remote ? 'remote' : null,
      });
    }
  }
  return jobs;
}

export async function fetchJobicyJobs(): Promise<RawDiscoveredJob[]> {
  const payload = await fetchJson<{
    jobs?: Array<{
      id: number;
      url: string;
      jobTitle: string;
      companyName: string;
      jobGeo?: string;
      jobType?: string[];
      annualSalaryMin?: string | number;
      annualSalaryMax?: string | number;
      salaryCurrency?: string;
      pubDate?: string;
      jobExcerpt?: string;
      jobDescription?: string;
    }>;
  }>('https://jobicy.com/api/v2/remote-jobs?count=50&industry=dev');

  return (payload?.jobs ?? [])
    .filter((item) => Boolean(item.url && item.jobTitle && item.companyName))
    .map((item) => {
      const salary = item.annualSalaryMin || item.annualSalaryMax
        ? `${item.salaryCurrency ?? ''} ${item.annualSalaryMin ?? ''}${item.annualSalaryMax ? `-${item.annualSalaryMax}` : ''} / yr`.trim()
        : null;
      const postedAt = item.pubDate ? new Date(item.pubDate) : null;
      return {
        sourceName: 'jobicy',
        sourceUrl: item.url,
        applyUrl: item.url,
        title: item.jobTitle,
        companyName: item.companyName,
        locationText: item.jobGeo ? `${item.jobGeo} (Remote)` : 'Remote',
        salaryText: salary,
        description: stripHtml(item.jobDescription || item.jobExcerpt).slice(0, 5000),
        postedAt: postedAt && !Number.isNaN(postedAt.getTime()) ? postedAt : null,
        tags: item.jobType ?? [],
        explicitWorkArrangement: 'remote' as JobWorkArrangement,
      };
    });
}

function parseHnHiringComment(commentText: string, objectId: string, author: string, createdAt: string | null): RawDiscoveredJob | null {
  const text = stripHtml(commentText);
  if (text.length < 40) return null;
  const firstLine = text.split('\n')[0]?.trim() ?? '';
  if (!firstLine.includes('|')) return null;

  const parts = firstLine.split('|').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;

  const companyName = parts[0].replace(/\(https?:\/\/[^)]+\)/giu, '').trim().slice(0, 80);
  const titlePart = parts.find((p, i) => i > 0 && /\b(?:engineer|developer|intern|full[\s-]?stack|front[\s-]?end|back[\s-]?end|swe|sde|software|founding)\b/iu.test(p))
    ?? parts[1];
  const locationPart = parts.find((p, i) => i > 0 && p !== titlePart && /\b(?:remote|hybrid|onsite|on-site|india|usa|us|uk|eu|europe|worldwide|global|sf|nyc|london|berlin|bangalore|delhi)\b/iu.test(p))
    ?? parts[2]
    ?? 'Remote / See post';

  if (!companyName || !titlePart || companyName.length < 2) return null;

  const urlMatch = text.match(/https?:\/\/[^\s<>)"']+/iu);
  const emailMatch = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/u);
  const sourceUrl = `https://news.ycombinator.com/item?id=${objectId}`;
  const postedAt = createdAt ? new Date(createdAt) : null;

  return {
    sourceName: 'hn_hiring',
    sourceUrl,
    applyUrl: urlMatch?.[0] ?? sourceUrl,
    title: titlePart.slice(0, 120),
    companyName,
    companyWebsite: urlMatch?.[0] ?? null,
    locationText: locationPart.slice(0, 100),
    description: text.slice(0, 5000),
    postedAt: postedAt && !Number.isNaN(postedAt.getTime()) ? postedAt : null,
    rawContactHint: {
      name: author ? `${author} (HN Poster)` : null,
      email: emailMatch?.[0] ?? null,
      roleTitle: 'Hiring Team / Poster on Hacker News',
      profileUrl: author ? `https://news.ycombinator.com/user?id=${encodeURIComponent(author)}` : null,
      note: emailMatch?.[0]
        ? `Publicly shared contact email in Hacker News Who is Hiring thread (${sourceUrl}).`
        : `Posted directly by ${author || 'company member'} in Hacker News Who is Hiring thread.`,
    },
  };
}

export async function fetchHackerNewsHiringJobs(): Promise<RawDiscoveredJob[]> {
  const threads = await fetchJson<{
    hits?: Array<{ objectID: string; title: string }>;
  }>('https://hn.algolia.com/api/v1/search_by_date?query=%22Ask%20HN%3A%20Who%20is%20hiring%22&tags=story,author_whoishiring&hitsPerPage=2');

  const latestThreadId = threads?.hits?.[0]?.objectID;
  if (!latestThreadId) return [];

  const comments = await fetchJson<{
    hits?: Array<{ objectID: string; author?: string; comment_text?: string; created_at?: string; parent_id?: number }>;
  }>(`https://hn.algolia.com/api/v1/search_by_date?tags=comment,story_${latestThreadId}&hitsPerPage=140`);

  const jobs: RawDiscoveredJob[] = [];
  for (const hit of comments?.hits ?? []) {
    if (!hit.comment_text || String(hit.parent_id) !== String(latestThreadId)) continue;
    const parsed = parseHnHiringComment(hit.comment_text, hit.objectID, hit.author ?? '', hit.created_at ?? null);
    if (parsed) jobs.push(parsed);
  }
  return jobs;
}

// Prioritized India-hiring & Global-Remote ATS boards first so both Quick and Overnight runs hit eligible roles fast
export const CURATED_ATS_BOARDS: Array<{ provider: 'greenhouse' | 'lever' | 'ashby'; token: string; companyName: string }> = [
  // Top verified live boards with active internships + India/Global-Remote roles
  { provider: 'greenhouse', token: 'agoda', companyName: 'Agoda' },
  { provider: 'lever', token: 'paytm', companyName: 'Paytm' },
  { provider: 'greenhouse', token: 'coinbase', companyName: 'Coinbase' },
  { provider: 'greenhouse', token: 'stripe', companyName: 'Stripe' },
  { provider: 'greenhouse', token: 'rubrik', companyName: 'Rubrik' },
  { provider: 'greenhouse', token: 'mongodb', companyName: 'MongoDB' },
  { provider: 'greenhouse', token: 'arcesiumllc', companyName: 'Arcesium' },
  { provider: 'greenhouse', token: 'airbnb', companyName: 'Airbnb' },
  { provider: 'greenhouse', token: 'figma', companyName: 'Figma' },
  { provider: 'greenhouse', token: 'cloudflare', companyName: 'Cloudflare' },
  { provider: 'greenhouse', token: 'datadog', companyName: 'Datadog' },
  { provider: 'ashby', token: 'notion', companyName: 'Notion' },
  { provider: 'ashby', token: 'ramp', companyName: 'Ramp' },
  { provider: 'ashby', token: 'perplexity', companyName: 'Perplexity' },
  { provider: 'greenhouse', token: 'enterpret', companyName: 'Enterpret' },
  { provider: 'ashby', token: 'Commure', companyName: 'Commure' },
  { provider: 'ashby', token: 'interview-kickstart', companyName: 'Interview Kickstart' },
  { provider: 'greenhouse', token: 'groww', companyName: 'Groww' },
  { provider: 'ashby', token: 'build-ai', companyName: 'Build AI' },
  { provider: 'ashby', token: 'realmalliance', companyName: 'Realm' },
  // Active India hubs & Global-Remote boards (monitored across waves for new openings)
  { provider: 'greenhouse', token: 'okta', companyName: 'Okta' },
  { provider: 'greenhouse', token: 'zscaler', companyName: 'Zscaler' },
  { provider: 'lever', token: 'meesho', companyName: 'Meesho' },
  { provider: 'greenhouse', token: 'inmobi', companyName: 'InMobi' },
  { provider: 'greenhouse', token: 'gitlab', companyName: 'GitLab' },
  { provider: 'greenhouse', token: 'razorpaysoftwareprivatelimited', companyName: 'Razorpay' },
  { provider: 'greenhouse', token: 'twilio', companyName: 'Twilio' },
  { provider: 'greenhouse', token: 'elastic', companyName: 'Elastic' },
  { provider: 'ashby', token: 'aiprise', companyName: 'AiPrise' },
  { provider: 'lever', token: 'cred', companyName: 'CRED' },
  { provider: 'ashby', token: 'airwallex', companyName: 'Airwallex' },
  { provider: 'ashby', token: 'atlan', companyName: 'Atlan' },
  { provider: 'greenhouse', token: 'castaigroupinc', companyName: 'Cast AI' },
  { provider: 'greenhouse', token: 'grafanalabs', companyName: 'Grafana Labs' },
  { provider: 'greenhouse', token: 'canonical', companyName: 'Canonical' },
  { provider: 'lever', token: 'spotify', companyName: 'Spotify' },
  { provider: 'ashby', token: 'posthog', companyName: 'PostHog' },
  { provider: 'ashby', token: 'supabase', companyName: 'Supabase' },
  { provider: 'ashby', token: 'replit', companyName: 'Replit' },
  { provider: 'greenhouse', token: 'vercel', companyName: 'Vercel' },
  { provider: 'greenhouse', token: 'dropbox', companyName: 'Dropbox' },
  { provider: 'ashby', token: 'linear', companyName: 'Linear' },
  { provider: 'ashby', token: 'vanta', companyName: 'Vanta' },
  // Live-verified additional India & remote-first startup boards
  { provider: 'greenhouse', token: 'sourcegraph91', companyName: 'Sourcegraph' },
  { provider: 'greenhouse', token: 'mixpanel', companyName: 'Mixpanel' },
  { provider: 'greenhouse', token: 'algolia', companyName: 'Algolia' },
  { provider: 'greenhouse', token: 'cockroachlabs', companyName: 'Cockroach Labs' },
  { provider: 'greenhouse', token: 'tailscale', companyName: 'Tailscale' },
  { provider: 'greenhouse', token: 'scaleai', companyName: 'Scale AI' },
  { provider: 'greenhouse', token: 'discord', companyName: 'Discord' },
  { provider: 'greenhouse', token: 'duolingo', companyName: 'Duolingo' },
  { provider: 'ashby', token: 'neon', companyName: 'Neon' },
  { provider: 'ashby', token: 'resend', companyName: 'Resend' },
  { provider: 'ashby', token: 'elevenlabs', companyName: 'ElevenLabs' },
  { provider: 'ashby', token: 'modal', companyName: 'Modal' },
  { provider: 'ashby', token: 'composio', companyName: 'Composio' },
  { provider: 'ashby', token: 'zapier', companyName: 'Zapier' },
  { provider: 'ashby', token: 'coder', companyName: 'Coder' },
  { provider: 'ashby', token: 'sanity', companyName: 'Sanity' },
  { provider: 'lever', token: 'pocketfm', companyName: 'Pocket FM' },
  { provider: 'ashby', token: 'atlys', companyName: 'Atlys' },
  { provider: 'ashby', token: 'kognitos', companyName: 'Kognitos' },
  { provider: 'ashby', token: 'firecrawl', companyName: 'Firecrawl' },
];

function prioritizeBoardJobs<T>(
  items: T[],
  getTitle: (item: T) => string,
  getTimestampMs: (item: T) => number,
): T[] {
  const interns: T[] = [];
  const others: T[] = [];
  for (const item of items) {
    if (/\b(?:intern|internship|co-?op|trainee|apprentice|student)\b/iu.test(getTitle(item))) {
      interns.push(item);
    } else {
      others.push(item);
    }
  }
  interns.sort((a, b) => getTimestampMs(b) - getTimestampMs(a));
  others.sort((a, b) => getTimestampMs(b) - getTimestampMs(a));
  // Keep 100% of internship postings + up to 150 newest non-intern postings
  return [...interns, ...others.slice(0, 150)];
}

export async function fetchAshbyBoard(token: string, companyName: string): Promise<RawDiscoveredJob[]> {
  const payload = await fetchJson<{
    jobs?: Array<{
      id: string;
      title: string;
      location?: string;
      secondaryLocations?: Array<{ location?: string }>;
      isRemote?: boolean;
      workplaceType?: string;
      employmentType?: string;
      isListed?: boolean;
      publishedAt?: string;
      jobUrl?: string;
      applyUrl?: string;
      descriptionPlain?: string;
      department?: string;
      team?: string;
      compensation?: {
        summaryComponents?: Array<{
          minValue?: number;
          maxValue?: number;
          currencyCode?: string;
          interval?: string;
        }>;
      };
    }>;
  }>(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(token)}?includeCompensation=true`);

  const listed = (payload?.jobs ?? [])
    .filter((item) => item.isListed !== false && Boolean(item.title && (item.jobUrl || item.applyUrl)));
  return prioritizeBoardJobs(
    listed,
    (item) => item.title,
    (item) => (item.publishedAt ? Date.parse(item.publishedAt) || 0 : 0),
  ).map((item) => {
      const locations = [item.location, ...(item.secondaryLocations ?? []).map((s) => s.location)].filter(Boolean);
      const comp = item.compensation?.summaryComponents?.[0];
      const salaryText = comp && (comp.minValue || comp.maxValue)
        ? `${comp.currencyCode ?? ''} ${comp.minValue ?? ''}${comp.maxValue ? `-${comp.maxValue}` : ''} ${comp.interval ?? ''}`.trim()
        : null;
      const wp = item.workplaceType?.toLowerCase();
      const explicitWorkArrangement: JobWorkArrangement | null =
        wp === 'remote' || item.isRemote ? 'remote' : wp === 'hybrid' ? 'hybrid' : wp === 'onsite' ? 'onsite' : null;
      const emp = item.employmentType?.toLowerCase();
      const explicitEmploymentType: JobEmploymentType | null =
        emp === 'intern' ? 'internship' : emp === 'fulltime' ? 'full_time' : emp === 'parttime' ? 'part_time' : emp === 'contract' ? 'contract' : null;
      const postedAt = item.publishedAt ? new Date(item.publishedAt) : null;

      return {
        sourceName: 'ashby',
        sourceUrl: item.jobUrl || item.applyUrl!,
        applyUrl: item.applyUrl || item.jobUrl!,
        title: item.title.trim(),
        companyName,
        careersUrl: `https://jobs.ashbyhq.com/${token}`,
        atsProvider: 'ashby',
        atsBoardToken: token,
        locationText: locations.join(' | ') || null,
        salaryText,
        description: (item.descriptionPlain ?? '').slice(0, 5000),
        postedAt: postedAt && !Number.isNaN(postedAt.getTime()) ? postedAt : null,
        tags: [item.department, item.team, item.employmentType].filter((t): t is string => Boolean(t)),
        explicitWorkArrangement,
        explicitEmploymentType,
      };
    });
}

export async function fetchGreenhouseBoard(token: string, companyName: string): Promise<RawDiscoveredJob[]> {
  const payload = await fetchJson<{
    jobs?: Array<{
      id: number;
      title: string;
      absolute_url: string;
      updated_at?: string;
      location?: { name?: string };
      content?: string;
    }>;
  }>(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs?content=true`);

  return prioritizeBoardJobs(
    payload?.jobs ?? [],
    (item) => item.title ?? '',
    (item) => (item.updated_at ? Date.parse(item.updated_at) || 0 : 0),
  ).map((item) => {
    const postedAt = item.updated_at ? new Date(item.updated_at) : null;
    return {
      sourceName: 'greenhouse',
      sourceUrl: item.absolute_url,
      applyUrl: item.absolute_url,
      title: item.title,
      companyName,
      careersUrl: `https://boards.greenhouse.io/${token}`,
      atsProvider: 'greenhouse',
      atsBoardToken: token,
      locationText: item.location?.name ?? null,
      description: stripHtml(item.content).slice(0, 5000),
      postedAt: postedAt && !Number.isNaN(postedAt.getTime()) ? postedAt : null,
    };
  });
}

export async function fetchLeverBoard(token: string, companyName: string): Promise<RawDiscoveredJob[]> {
  const payload = await fetchJson<Array<{
    id: string;
    text: string;
    hostedUrl: string;
    applyUrl?: string;
    createdAt?: number;
    categories?: { location?: string; commitment?: string; team?: string };
    descriptionPlain?: string;
    workplaceType?: string;
  }>>(`https://api.lever.co/v0/postings/${encodeURIComponent(token)}?mode=json`);

  if (!Array.isArray(payload)) return [];
  return prioritizeBoardJobs(
    payload,
    (item) => item.text ?? '',
    (item) => (typeof item.createdAt === 'number' ? item.createdAt : 0),
  ).map((item) => {
    const loc = [item.categories?.location, item.workplaceType].filter(Boolean).join(' · ');
    const postedAt = typeof item.createdAt === 'number' ? new Date(item.createdAt) : null;
    const commitment = item.categories?.commitment?.toLowerCase() ?? '';
    const explicitEmploymentType: JobEmploymentType | null =
      commitment.includes('intern') ? 'internship' : commitment.includes('full') ? 'full_time' : commitment.includes('contract') ? 'contract' : null;
    return {
      sourceName: 'lever',
      sourceUrl: item.hostedUrl,
      applyUrl: item.applyUrl || item.hostedUrl,
      title: item.text,
      companyName,
      careersUrl: `https://jobs.lever.co/${token}`,
      atsProvider: 'lever',
      atsBoardToken: token,
      locationText: loc || null,
      description: (item.descriptionPlain ?? '').slice(0, 5000),
      postedAt: postedAt && !Number.isNaN(postedAt.getTime()) ? postedAt : null,
      tags: [item.categories?.commitment, item.categories?.team].filter((t): t is string => Boolean(t)),
      explicitEmploymentType,
    };
  });
}

export function buildFirecrawlJobQueries(options: {
  roleTitles: string[];
  internOnly: boolean;
  includeNational: boolean;
  includeInternational: boolean;
  homeCountry: string | null;
}): string[] {
  const atsSites = '(site:boards.greenhouse.io OR site:job-boards.greenhouse.io OR site:jobs.lever.co OR site:jobs.ashbyhq.com OR site:apply.workable.com OR site:jobs.smartrecruiters.com)';
  const indiaStartupSites = '(site:wellfound.com/jobs OR site:internshala.com/internship/detail OR site:unstop.com/internships OR site:cuvette.tech OR site:cutshort.io OR site:instahyre.com)';
  const ycAndRemoteSites = '(site:workatastartup.com OR site:ycombinator.com/companies OR site:wellfound.com/jobs OR site:himalayas.app/companies)';
  const home = options.homeCountry || 'India';
  const baseRoles = options.roleTitles.length > 0 ? options.roleTitles.slice(0, 6) : ['Software Engineering Intern'];

  const queries: string[] = [];

  // High-yield broad unquoted queries first (catch SDE Intern, React/Node Intern, Full Stack Intern, Web Dev Intern)
  if (options.includeNational) {
    if (options.internOnly) {
      queries.push(`${indiaStartupSites} (intern OR internship) (react OR "node.js" OR "full stack" OR backend OR frontend OR software) (remote OR "work from home" OR ${home})`);
      queries.push(`${atsSites} (intern OR internship) (software OR frontend OR backend OR "full stack" OR web) (${home} OR Bengaluru OR Mumbai OR Hyderabad OR Pune OR Remote)`);
      queries.push(`${ycAndRemoteSites} (intern OR internship) (software OR "full stack" OR react OR typescript OR node) (${home} OR Remote OR Worldwide OR APAC)`);
    } else {
      queries.push(`${indiaStartupSites} (junior OR fresher OR entry OR intern) (react OR "node.js" OR "full stack" OR backend OR software) (remote OR ${home})`);
      queries.push(`${atsSites} (software engineer OR full stack OR frontend OR backend) (${home} OR Bengaluru OR Remote)`);
    }
  }

  if (options.includeInternational) {
    const levelTerms = options.internOnly ? '(intern OR internship)' : '(junior OR entry OR intern OR software)';
    queries.push(`${atsSites} ${levelTerms} (software OR "full stack" OR frontend OR backend) ("remote worldwide" OR "work from anywhere" OR "remote anywhere" OR APAC)`);
    queries.push(`${atsSites} ${levelTerms} (software OR "full stack" OR backend OR frontend) ("relocation support" OR "relocation assistance" OR "relocation package")`);
  }

  // Role-specific unquoted queries for deeper Wave 2+ coverage
  for (const role of baseRoles) {
    const cleanRole = role.replace(/["]+/gu, '').trim();
    const internWord = options.internOnly && !/intern/iu.test(cleanRole) ? ' internship' : '';
    if (options.includeNational) {
      queries.push(`${indiaStartupSites} ${cleanRole}${internWord} (${home} OR Remote OR "Work from home")`);
      queries.push(`${atsSites} ${cleanRole}${internWord} (${home} OR Bengaluru OR Remote)`);
      queries.push(`${ycAndRemoteSites} ${cleanRole}${internWord} ("Remote - ${home}" OR Bengaluru OR Mumbai OR ${home})`);
    }
    if (options.includeInternational) {
      queries.push(`${atsSites} ${cleanRole}${internWord} ("Remote Worldwide" OR "Work from anywhere" OR APAC)`);
      queries.push(`${atsSites} ${cleanRole}${internWord} ("relocation support" OR "relocation assistance" OR "relocation package")`);
    }
  }

  return Array.from(new Set(queries));
}

export async function fetchFirecrawlDiscoveryJobs(options: {
  apiKey: string;
  roleTitles: string[];
  internOnly: boolean;
  includeNational: boolean;
  includeInternational: boolean;
  homeCountry: string | null;
  creditBudget: number;
  queryOffset?: number;
}): Promise<{ jobs: RawDiscoveredJob[]; creditsUsed: number; queriesConsumed: number; error: string | null }> {
  if (!options.apiKey.trim() || options.creditBudget <= 0) {
    return { jobs: [], creditsUsed: 0, queriesConsumed: 0, error: null };
  }

  const allQueries = buildFirecrawlJobQueries(options);
  const offset = Math.max(0, options.queryOffset ?? 0);
  const maxQueries = Math.min(options.creditBudget, 12);
  const batch = allQueries.slice(offset, offset + maxQueries);

  if (batch.length === 0) {
    return { jobs: [], creditsUsed: 0, queriesConsumed: 0, error: null };
  }

  const jobs: RawDiscoveredJob[] = [];
  const seenUrls = new Set<string>();
  let creditsUsed = 0;
  let queriesConsumed = 0;
  let lastError: string | null = null;

  for (const query of batch) {
    if (creditsUsed >= options.creditBudget) break;
    const res = await firecrawlWebSearch({
      apiKey: options.apiKey,
      query,
      limit: 15,
      tbs: 'qdr:m',
    });
    creditsUsed += 1;
    queriesConsumed += 1;
    if (!res.ok) {
      lastError = res.error;
      break;
    }

    for (const hit of res.hits) {
      const cleanUrl = await resolveRedirectUrl(hit.url);
      if (/google\.[a-z.]+\/(?:goto|url)/iu.test(cleanUrl) || seenUrls.has(cleanUrl)) continue;
      seenUrls.add(cleanUrl);

      const cleanedTitle = hit.title.replace(/\s*\|\s*(?:Greenhouse|Lever|Ashby|Wellfound|Internshala|Cutshort|Unstop|Cuvette|Instahyre|Workable|SmartRecruiters|Himalayas).*$/iu, '').trim();
      const parts = cleanedTitle.split(/\s+(?:at|-|–|\|)\s+/iu).map((p) => p.trim()).filter(Boolean);
      const title = parts[0] || cleanedTitle;
      const host = (() => {
        try { return new URL(cleanUrl).hostname.replace(/^www\./u, ''); } catch { return ''; }
      })();
      let companyName = parts[1] || host;
      let parsedLocation: string | null = null;

      if (/[•·]/u.test(companyName)) {
        const compParts = companyName.split(/[•·]/u).map((p) => p.trim()).filter(Boolean);
        companyName = compParts[0] || companyName;
        if (compParts[1]) parsedLocation = compParts.slice(1).join(', ');
      }
      const atsTokenMatch = cleanUrl.match(/(?:(?:job-)?boards\.greenhouse\.io|jobs\.lever\.co|jobs\.ashbyhq\.com|apply\.workable\.com|jobs\.smartrecruiters\.com)\/([^/?#]+)/iu);
      if (atsTokenMatch?.[1] && (!parts[1] || /greenhouse|lever|ashby|workable|smartrecruiters/iu.test(parts[1]))) {
        companyName = atsTokenMatch[1].replace(/[-_]+/gu, ' ').replace(/\b\w/gu, (c) => c.toUpperCase());
      }

      const snippetBlob = `${hit.title} ${hit.description ?? ''}`;
      const inferredLoc =
        parsedLocation
        || (/\b(?:work\s+from\s+home|wfh|remote)\b/iu.test(snippetBlob)
          ? (/\bindia\b/iu.test(snippetBlob) ? 'Remote - India' : 'Remote')
          : options.homeCountry);

      jobs.push({
        sourceName: 'firecrawl',
        sourceUrl: cleanUrl,
        applyUrl: cleanUrl,
        title: title.slice(0, 120),
        companyName: companyName.slice(0, 80),
        locationText: inferredLoc,
        description: (hit.markdown || hit.description || '').slice(0, 5000),
        postedAt: new Date(),
        explicitEmploymentType: options.internOnly ? 'internship' : null,
      });
    }
  }
  return { jobs, creditsUsed, queriesConsumed, error: lastError };
}

function cleanFeedHtml(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gu, '$1')
    .replace(/<[^>]+>/gu, ' ')
    .replace(/&amp;/gu, '&')
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&quot;/gu, '"')
    .replace(/&#39;/gu, "'")
    .replace(/\s+/gu, ' ')
    .trim();
}

export async function fetchHimalayasJobs(internOnly: boolean): Promise<RawDiscoveredJob[]> {
  const urls = internOnly
    ? [
        'https://himalayas.app/jobs/api/search?q=intern&worldwide=true&limit=50',
        'https://himalayas.app/jobs/api/search?q=intern&country=IN&limit=50',
        'https://himalayas.app/jobs/api/search?q=software+intern&limit=50',
        'https://himalayas.app/jobs/api?limit=50',
      ]
    : [
        'https://himalayas.app/jobs/api/search?q=software+engineer&worldwide=true&limit=50',
        'https://himalayas.app/jobs/api/search?q=developer&country=IN&limit=50',
        'https://himalayas.app/jobs/api/search?q=intern&worldwide=true&limit=50',
      ];

  const seen = new Set<string>();
  const jobs: RawDiscoveredJob[] = [];

  for (const url of urls) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'CareerScout/0.8', Accept: 'application/json' },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) continue;
      const payload = (await res.json()) as {
        jobs?: Array<{
          title?: string;
          companyName?: string;
          excerpt?: string;
          description?: string;
          applicationLink?: string;
          guid?: string;
          employmentType?: string;
          locationRestrictions?: string[];
          categories?: string[];
          pubDate?: number | string;
          minSalary?: number | null;
          maxSalary?: number | null;
          currency?: string | null;
        }>;
      };

      for (const item of payload.jobs ?? []) {
        const link = item.applicationLink || item.guid;
        if (!item.title || !item.companyName || !link || seen.has(link)) continue;
        seen.add(link);

        const locs = Array.isArray(item.locationRestrictions) ? item.locationRestrictions.filter(Boolean) : [];
        const locationText = locs.length > 0 ? `Remote (${locs.slice(0, 4).join(', ')})` : 'Remote (Worldwide)';
        const salaryText =
          item.minSalary && item.maxSalary
            ? `${item.currency || 'USD'} ${item.minSalary}-${item.maxSalary}`
            : item.minSalary
              ? `${item.currency || 'USD'} ${item.minSalary}+`
              : null;
        const postedAt =
          typeof item.pubDate === 'number'
            ? new Date(item.pubDate > 1e12 ? item.pubDate : item.pubDate * 1000)
            : item.pubDate
              ? new Date(item.pubDate)
              : null;

        jobs.push({
          sourceName: 'himalayas',
          sourceUrl: link,
          applyUrl: link,
          title: item.title.trim().slice(0, 160),
          companyName: item.companyName.trim().slice(0, 120),
          locationText,
          salaryText,
          description: cleanFeedHtml(item.description || item.excerpt).slice(0, 5000),
          tags: Array.isArray(item.categories) ? item.categories.slice(0, 10) : [],
          postedAt: postedAt && !Number.isNaN(postedAt.getTime()) ? postedAt : null,
          explicitWorkArrangement: 'remote',
          explicitEmploymentType: /intern/iu.test(item.employmentType ?? '') ? 'internship' : null,
        });
      }
    } catch {
      continue;
    }
  }
  return jobs;
}

export async function fetchRemoteOkJobs(internOnly: boolean): Promise<RawDiscoveredJob[]> {
  try {
    const res = await fetch('https://remoteok.com/api', {
      headers: { 'User-Agent': 'CareerScout/0.8 (local job researcher)', Accept: 'application/json' },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return [];
    const payload = (await res.json()) as Array<{
      id?: string;
      position?: string;
      company?: string;
      location?: string;
      tags?: string[];
      url?: string;
      apply_url?: string;
      description?: string;
      date?: string;
      salary_min?: number;
      salary_max?: number;
    }>;

    if (!Array.isArray(payload)) return [];
    const jobs: RawDiscoveredJob[] = [];

    for (const item of payload) {
      if (!item.position || !item.company) continue;
      if (internOnly && !/\b(?:intern|internship|co-?op|trainee|apprentice)\b/iu.test(`${item.position} ${(item.tags ?? []).join(' ')}`)) {
        continue;
      }
      const link = item.apply_url || item.url;
      if (!link) continue;
      const salaryText =
        item.salary_min && item.salary_max
          ? `USD ${item.salary_min}-${item.salary_max}`
          : null;
      const postedAt = item.date ? new Date(item.date) : null;

      jobs.push({
        sourceName: 'remoteok',
        sourceUrl: item.url || link,
        applyUrl: link,
        title: item.position.trim().slice(0, 160),
        companyName: item.company.trim().slice(0, 120),
        locationText: item.location?.trim() ? `Remote (${item.location.trim()})` : 'Remote (Worldwide)',
        salaryText,
        description: cleanFeedHtml(item.description).slice(0, 5000),
        tags: Array.isArray(item.tags) ? item.tags.slice(0, 12) : [],
        postedAt: postedAt && !Number.isNaN(postedAt.getTime()) ? postedAt : null,
        explicitWorkArrangement: 'remote',
      });
    }
    return jobs.slice(0, 200);
  } catch {
    return [];
  }
}

export async function fetchWeWorkRemotelyJobs(): Promise<RawDiscoveredJob[]> {
  const feeds = [
    'https://weworkremotely.com/categories/remote-programming-jobs.rss',
    'https://weworkremotely.com/categories/remote-full-stack-programming-jobs.rss',
  ];
  const seen = new Set<string>();
  const jobs: RawDiscoveredJob[] = [];

  for (const feedUrl of feeds) {
    try {
      const res = await fetch(feedUrl, {
        headers: { 'User-Agent': 'CareerScout/0.8', Accept: 'application/rss+xml, application/xml, text/xml' },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) continue;
      const xml = await res.text();
      const items = xml.match(/<item>[\s\S]*?<\/item>/giu) ?? [];

      for (const block of items) {
        const readTag = (tag: string) => {
          const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\/${tag}>`, 'iu'));
          return m?.[1] ? cleanFeedHtml(m[1]) : '';
        };
        const fullTitle = readTag('title');
        const link = readTag('link');
        if (!fullTitle || !link || seen.has(link)) continue;
        seen.add(link);

        const colonIdx = fullTitle.indexOf(':');
        const companyName = colonIdx > 0 ? fullTitle.slice(0, colonIdx).trim() : 'Remote Company';
        const title = colonIdx > 0 ? fullTitle.slice(colonIdx + 1).trim() : fullTitle;
        const region = readTag('region');
        const pubDateRaw = readTag('pubDate');
        const postedAt = pubDateRaw ? new Date(pubDateRaw) : null;

        jobs.push({
          sourceName: 'weworkremotely',
          sourceUrl: link,
          applyUrl: link,
          title: title.slice(0, 160),
          companyName: companyName.slice(0, 120),
          locationText: region ? `Remote (${region})` : 'Remote (Worldwide)',
          description: readTag('description').slice(0, 5000),
          postedAt: postedAt && !Number.isNaN(postedAt.getTime()) ? postedAt : null,
          explicitWorkArrangement: 'remote',
        });
      }
    } catch {
      continue;
    }
  }
  return jobs;
}

export async function fetchWorkingNomadsJobs(): Promise<RawDiscoveredJob[]> {
  try {
    const res = await fetch('https://www.workingnomads.com/api/exposed_jobs/', {
      headers: { 'User-Agent': 'CareerScout/0.8', Accept: 'application/json' },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return [];
    const payload = (await res.json()) as Array<{
      url?: string;
      title?: string;
      description?: string;
      company_name?: string;
      category_name?: string;
      tags?: string;
      location?: string;
      pub_date?: string;
    }>;

    if (!Array.isArray(payload)) return [];
    const jobs: RawDiscoveredJob[] = [];

    for (const item of payload) {
      if (!item.title || !item.company_name || !item.url) continue;
      if (item.category_name && !/development|software|engineering|dev/iu.test(item.category_name) && !/intern/iu.test(item.title)) {
        continue;
      }
      const postedAt = item.pub_date ? new Date(item.pub_date) : null;
      jobs.push({
        sourceName: 'workingnomads',
        sourceUrl: item.url,
        applyUrl: item.url,
        title: item.title.trim().slice(0, 160),
        companyName: item.company_name.trim().slice(0, 120),
        locationText: item.location?.trim() || 'Remote (Worldwide)',
        description: cleanFeedHtml(item.description).slice(0, 5000),
        tags: item.tags ? item.tags.split(',').map((t) => t.trim()).filter(Boolean).slice(0, 10) : [],
        postedAt: postedAt && !Number.isNaN(postedAt.getTime()) ? postedAt : null,
        explicitWorkArrangement: 'remote',
      });
    }
    return jobs.slice(0, 200);
  } catch {
    return [];
  }
}

export async function fetchTheMuseInternships(): Promise<RawDiscoveredJob[]> {
  const jobs: RawDiscoveredJob[] = [];
  const seen = new Set<string>();

  for (const page of [1, 2]) {
    try {
      const res = await fetch(
        `https://www.themuse.com/api/public/jobs?category=Software%20Engineering&level=Internship&page=${page}`,
        {
          headers: { 'User-Agent': 'CareerScout/0.8', Accept: 'application/json' },
          signal: AbortSignal.timeout(12_000),
        },
      );
      if (!res.ok) break;
      const payload = (await res.json()) as {
        results?: Array<{
          name?: string;
          company?: { name?: string };
          locations?: Array<{ name?: string }>;
          refs?: { landing_page?: string };
          contents?: string;
          publication_date?: string;
        }>;
      };

      for (const item of payload.results ?? []) {
        const link = item.refs?.landing_page;
        if (!item.name || !item.company?.name || !link || seen.has(link)) continue;
        seen.add(link);

        const locs = (item.locations ?? []).map((l) => l.name).filter(Boolean);
        const locationText = locs.join(', ') || 'Unspecified';
        const postedAt = item.publication_date ? new Date(item.publication_date) : null;

        jobs.push({
          sourceName: 'themuse',
          sourceUrl: link,
          applyUrl: link,
          title: item.name.trim().slice(0, 160),
          companyName: item.company.name.trim().slice(0, 120),
          locationText,
          description: cleanFeedHtml(item.contents).slice(0, 5000),
          postedAt: postedAt && !Number.isNaN(postedAt.getTime()) ? postedAt : null,
          explicitEmploymentType: 'internship',
        });
      }
    } catch {
      break;
    }
  }
  return jobs;
}
