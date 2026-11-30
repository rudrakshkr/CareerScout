import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileText,
  LoaderCircle,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import type { ApiUser } from '../lib/api';
import {
  onboardingApi,
  type EducationInput,
  type ExperienceInput,
  type OnboardingData,
  type ProjectInput,
  type SkillInput,
} from './onboardingApi';
import { extractResumeFacts, type ResumeFactCandidate } from './resume-fact-extractor';
import { resumeApi } from './resumeApi';
import ResumeManager from './ResumeManager';

interface AutofillSummary {
  filename: string;
  personalFields: string[];
  educationAdded: number;
  experienceAdded: number;
  projectsAdded: number;
  skillsAdded: number;
  starterPrefsAdded: boolean;
  totalExtracted: number;
  skippedOrDuplicate: number;
}

const VALID_EDU_LEVELS = new Set([
  'high_school', 'diploma', 'associate', 'bachelor', 'master', 'doctorate', 'bootcamp', 'other',
]);
const VALID_EMP_TYPES = new Set([
  'internship', 'full_time', 'part_time', 'contract', 'freelance', 'volunteer', 'apprenticeship', 'other',
]);
const VALID_WORK_MODES = new Set(['remote', 'hybrid', 'onsite']);
const VALID_SKILL_CATS = new Set([
  'programming_language', 'frontend', 'backend', 'database', 'tool', 'cloud', 'testing', 'soft_skill', 'other',
]);

function normKey(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase().replace(/\s+/gu, ' ');
}

function safeUrl(raw: string | null | undefined): string | null {
  if (!raw?.trim()) return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

function safeDate(raw: string | null | undefined): string | null {
  if (!raw?.trim()) return null;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}(?:-\d{2})?$/u.test(trimmed)) return trimmed;
  return null;
}

function safeGradYear(raw: number | null | undefined): number | null {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) return null;
  return raw >= 1900 && raw <= 2200 ? raw : null;
}

function inferStarterRole(
  facts: ResumeFactCandidate[],
  currentTitle: string | null,
  headline: string | null,
): { title: string; category: string; seniority: string } {
  const combined = [
    currentTitle ?? '',
    headline ?? '',
    ...facts.filter((f) => f.kind === 'skill').map((f) => f.value),
    ...facts.filter((f) => f.kind === 'education').map((f) => `${f.degree ?? ''} ${f.fieldOfStudy ?? ''}`),
  ].join(' ');

  const hasCurrentEdu = facts.some((f) => f.kind === 'education' && f.isCurrent);
  const hasFullTimeExp = facts.some((f) => f.kind === 'experience' && f.employmentType === 'full_time');
  const looksStudent = (hasCurrentEdu || /\b(?:student|undergraduate|pursuing|b\.?\s?tech|bachelor|intern)\b/iu.test(combined)) && !hasFullTimeExp;
  const seniority = looksStudent ? 'internship' : 'entry_level';

  const hasFrontend = /\b(?:react|next\.js|vue|angular|html|css|tailwind)\b/iu.test(combined);
  const hasBackend = /\b(?:node\.js|express|django|fastapi|spring|postgresql|mongodb|sql|nestjs)\b/iu.test(combined);

  if (hasFrontend && hasBackend) {
    return {
      title: looksStudent ? 'Full-Stack Developer Intern' : 'Full-Stack Developer',
      category: 'full_stack',
      seniority,
    };
  }
  if (hasFrontend) {
    return {
      title: looksStudent ? 'Frontend Developer Intern' : 'Frontend Developer',
      category: 'frontend',
      seniority,
    };
  }
  if (hasBackend) {
    return {
      title: looksStudent ? 'Backend Developer Intern' : 'Backend Developer',
      category: 'backend',
      seniority,
    };
  }
  return {
    title: looksStudent ? 'Software Engineering Intern' : 'Software Engineer',
    category: 'software_engineering',
    seniority,
  };
}

export default function ResumeAutofillStep({
  user,
  data,
  onAutofilled,
  onResumesChanged,
  onSkip,
  onContinueAfterAutofill,
}: {
  user: ApiUser;
  data: OnboardingData | null;
  onAutofilled: (notice: string) => Promise<void>;
  onResumesChanged?: () => void;
  onSkip: () => void;
  onContinueAfterAutofill: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [busyStage, setBusyStage] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [summary, setSummary] = useState<AutofillSummary | null>(null);
  const [showManager, setShowManager] = useState(false);

  async function applyExtractedFactsToProfile(resumeId: string, filename: string) {
    setBusyStage('Reading resume text and extracting profile details…');
    const text = await resumeApi.readText(resumeId, true);
    const facts = extractResumeFacts(text);

    if (facts.length === 0) {
      setSummary({
        filename,
        personalFields: [],
        educationAdded: 0,
        experienceAdded: 0,
        projectsAdded: 0,
        skillsAdded: 0,
        starterPrefsAdded: false,
        totalExtracted: 0,
        skippedOrDuplicate: 0,
      });
      await onAutofilled(`Uploaded "${filename}", but no structured fields were detected. You can fill in your details in the next steps.`);
      return;
    }

    setBusyStage(`Found ${facts.length} facts — autofilling your onboarding sections…`);
    const latest = await onboardingApi.get();

    // 1. Personal details (only fill blank fields so existing user edits are never overwritten)
    const personalUpdates: Record<string, string | null> = {};
    const personalLabels: string[] = [];
    const pickFact = (kind: ResumeFactCandidate['kind']) => facts.find((f) => f.kind === kind)?.value?.trim() ?? null;

    const candidatePersonal: Array<{ key: keyof OnboardingData['profile']; label: string; value: string | null }> = [
      { key: 'phone', label: 'Phone', value: pickFact('phone') },
      { key: 'currentTitle', label: 'Current title', value: pickFact('currentTitle') },
      { key: 'locationCity', label: 'City', value: pickFact('locationCity') },
      { key: 'locationCountry', label: 'Country', value: pickFact('locationCountry') },
      { key: 'headline', label: 'Headline', value: pickFact('headline') },
      { key: 'portfolioUrl', label: 'Portfolio URL', value: safeUrl(pickFact('portfolioUrl')) },
      { key: 'linkedinUrl', label: 'LinkedIn URL', value: safeUrl(pickFact('linkedinUrl')) },
      { key: 'githubUrl', label: 'GitHub URL', value: safeUrl(pickFact('githubUrl')) },
    ];

    for (const item of candidatePersonal) {
      const existingVal = latest.profile[item.key];
      const isBlank = typeof existingVal !== 'string' || !existingVal.trim();
      if (isBlank && item.value) {
        personalUpdates[item.key] = item.value;
        personalLabels.push(item.label);
      }
    }

    let skippedOrDuplicate = 0;

    if (personalLabels.length > 0) {
      try {
        await onboardingApi.patchPersonal({
          displayName: latest.user.displayName || user.displayName,
          phone: (personalUpdates.phone ?? latest.profile.phone) || null,
          locationCity: (personalUpdates.locationCity ?? latest.profile.locationCity) || null,
          locationCountry: (personalUpdates.locationCountry ?? latest.profile.locationCountry) || null,
          headline: (personalUpdates.headline ?? latest.profile.headline) || null,
          currentTitle: (personalUpdates.currentTitle ?? latest.profile.currentTitle) || null,
          portfolioUrl: (personalUpdates.portfolioUrl ?? latest.profile.portfolioUrl) || null,
          linkedinUrl: (personalUpdates.linkedinUrl ?? latest.profile.linkedinUrl) || null,
          githubUrl: (personalUpdates.githubUrl ?? latest.profile.githubUrl) || null,
        });
      } catch {
        // Fallback: try saving non-URL personal fields if one extracted URL was rejected
        try {
          await onboardingApi.patchPersonal({
            displayName: latest.user.displayName || user.displayName,
            phone: (personalUpdates.phone ?? latest.profile.phone) || null,
            locationCity: (personalUpdates.locationCity ?? latest.profile.locationCity) || null,
            locationCountry: (personalUpdates.locationCountry ?? latest.profile.locationCountry) || null,
            headline: (personalUpdates.headline ?? latest.profile.headline) || null,
            currentTitle: (personalUpdates.currentTitle ?? latest.profile.currentTitle) || null,
            portfolioUrl: latest.profile.portfolioUrl || null,
            linkedinUrl: latest.profile.linkedinUrl || null,
            githubUrl: latest.profile.githubUrl || null,
          });
        } catch {
          skippedOrDuplicate += personalLabels.length;
          personalLabels.length = 0;
        }
      }
    }

    // 2. Education
    const existingEduKeys = new Set(
      latest.education.map((e) => `${normKey(e.institution)}|${normKey(e.degree)}`),
    );
    let educationAdded = 0;
    let eduOrder = latest.education.length;

    for (const fact of facts.filter((f) => f.kind === 'education')) {
      const institution = (fact.institution || fact.value || '').trim();
      if (!institution) continue;
      const key = `${normKey(institution)}|${normKey(fact.degree)}`;
      if (existingEduKeys.has(key)) {
        skippedOrDuplicate += 1;
        continue;
      }
      const input: EducationInput = {
        institution: institution.slice(0, 180),
        educationLevel: fact.educationLevel && VALID_EDU_LEVELS.has(fact.educationLevel) ? fact.educationLevel : null,
        degree: fact.degree?.trim().slice(0, 120) || null,
        fieldOfStudy: fact.fieldOfStudy?.trim().slice(0, 120) || null,
        startDate: safeDate(fact.startDate),
        endDate: fact.isCurrent ? null : safeDate(fact.endDate),
        graduationYear: safeGradYear(fact.graduationYear),
        grade: fact.grade?.trim().slice(0, 40) || null,
        description: fact.educationDescription?.trim().slice(0, 1000) || null,
        isCurrent: Boolean(fact.isCurrent),
        sortOrder: eduOrder,
      };
      try {
        await onboardingApi.createEducation(input);
        existingEduKeys.add(key);
        educationAdded += 1;
        eduOrder += 1;
      } catch {
        skippedOrDuplicate += 1;
      }
    }

    // 3. Experience
    const existingExpKeys = new Set(
      latest.experience.map((x) => `${normKey(x.companyName)}|${normKey(x.jobTitle)}`),
    );
    let experienceAdded = 0;
    let expOrder = latest.experience.length;

    for (const fact of facts.filter((f) => f.kind === 'experience')) {
      const companyName = (fact.companyName || '').trim();
      const jobTitle = (fact.jobTitle || fact.value || '').trim();
      if (!companyName || !jobTitle) continue;
      const key = `${normKey(companyName)}|${normKey(jobTitle)}`;
      if (existingExpKeys.has(key)) {
        skippedOrDuplicate += 1;
        continue;
      }
      const input: ExperienceInput = {
        companyName: companyName.slice(0, 160),
        jobTitle: jobTitle.slice(0, 160),
        employmentType: fact.employmentType && VALID_EMP_TYPES.has(fact.employmentType) ? fact.employmentType : 'internship',
        location: fact.experienceLocation?.trim().slice(0, 120) || null,
        workArrangement: fact.workArrangement && VALID_WORK_MODES.has(fact.workArrangement) ? fact.workArrangement : null,
        startDate: safeDate(fact.experienceStartDate),
        endDate: fact.experienceIsCurrent ? null : safeDate(fact.experienceEndDate),
        isCurrent: Boolean(fact.experienceIsCurrent),
        description: fact.experienceDescription?.trim().slice(0, 1500) || null,
        achievements: fact.achievements?.trim().slice(0, 1500) || null,
        sortOrder: expOrder,
      };
      try {
        await onboardingApi.createExperience(input);
        existingExpKeys.add(key);
        experienceAdded += 1;
        expOrder += 1;
      } catch {
        skippedOrDuplicate += 1;
      }
    }

    // 4. Projects
    const existingProjKeys = new Set(latest.projects.map((p) => normKey(p.name)));
    let projectsAdded = 0;
    let projOrder = latest.projects.length;

    for (const fact of facts.filter((f) => f.kind === 'project')) {
      const name = (fact.projectName || fact.value || '').trim();
      if (!name) continue;
      const key = normKey(name);
      if (existingProjKeys.has(key)) {
        skippedOrDuplicate += 1;
        continue;
      }
      const input: ProjectInput = {
        name: name.slice(0, 140),
        tagline: fact.tagline?.trim().slice(0, 180) || null,
        description: fact.projectDescription?.trim().slice(0, 1800) || null,
        role: fact.role?.trim().slice(0, 120) || null,
        projectUrl: safeUrl(fact.projectUrl),
        repositoryUrl: safeUrl(fact.repositoryUrl),
        startDate: safeDate(fact.projectStartDate),
        endDate: fact.isOngoing ? null : safeDate(fact.projectEndDate),
        isOngoing: Boolean(fact.isOngoing),
        sortOrder: projOrder,
        technologies: Array.isArray(fact.technologies)
          ? fact.technologies.map((t) => t.trim()).filter(Boolean).slice(0, 15)
          : [],
      };
      try {
        await onboardingApi.createProject(input);
        existingProjKeys.add(key);
        projectsAdded += 1;
        projOrder += 1;
      } catch {
        skippedOrDuplicate += 1;
      }
    }

    // 5. Skills
    const existingSkillKeys = new Set(latest.skills.map((s) => normKey(s.name)));
    let skillsAdded = 0;
    let skillOrder = latest.skills.length;

    for (const fact of facts.filter((f) => f.kind === 'skill')) {
      const name = fact.value.trim();
      if (!name) continue;
      const key = normKey(name);
      if (existingSkillKeys.has(key)) {
        skippedOrDuplicate += 1;
        continue;
      }
      const input: SkillInput = {
        name: name.slice(0, 80),
        category: fact.category && VALID_SKILL_CATS.has(fact.category) ? fact.category : 'other',
        proficiency: 'intermediate',
        yearsExperience: null,
        isHighlighted: skillOrder < 6,
        sortOrder: skillOrder,
      };
      try {
        await onboardingApi.createSkill(input);
        existingSkillKeys.add(key);
        skillsAdded += 1;
        skillOrder += 1;
      } catch {
        skippedOrDuplicate += 1;
      }
    }

    // 6. Pre-fill starter Job Preferences ONLY if the user has no roles or locations configured yet
    let starterPrefsAdded = false;
    const detectedCountry = (personalUpdates.locationCountry ?? latest.profile.locationCountry)?.trim() || null;
    const detectedCity = (personalUpdates.locationCity ?? latest.profile.locationCity)?.trim() || null;

    if (latest.preferredRoles.length === 0 && latest.preferredLocations.length === 0 && detectedCountry) {
      const starterRole = inferStarterRole(
        facts,
        (personalUpdates.currentTitle ?? latest.profile.currentTitle) || null,
        (personalUpdates.headline ?? latest.profile.headline) || null,
      );
      try {
        await onboardingApi.savePreferences({
          minimumSalary: latest.preferences?.minimumSalary ?? null,
          maximumSalary: latest.preferences?.maximumSalary ?? null,
          salaryCurrency: latest.preferences?.salaryCurrency ?? (detectedCountry.toLowerCase() === 'india' ? 'INR' : 'USD'),
          salaryPeriod: latest.preferences?.salaryPeriod ?? 'monthly',
          paidPreference: latest.preferences?.paidPreference ?? 'paid_preferred',
          workArrangement: latest.preferences?.workArrangement ?? 'remote_preferred',
          willingToRelocate: latest.preferences?.willingToRelocate ?? false,
          roles: [{ ...starterRole, priority: 0 }],
          locations: [{ city: detectedCity, region: null, country: detectedCountry, priority: 0 }],
        });
        starterPrefsAdded = true;
      } catch {
        // Non-critical: user can set preferences manually on Step 7
      }
    }

    const resultSummary: AutofillSummary = {
      filename,
      personalFields: personalLabels,
      educationAdded,
      experienceAdded,
      projectsAdded,
      skillsAdded,
      starterPrefsAdded,
      totalExtracted: facts.length,
      skippedOrDuplicate,
    };
    setSummary(resultSummary);

    const filledCount =
      personalLabels.length + educationAdded + experienceAdded + projectsAdded + skillsAdded + (starterPrefsAdded ? 1 : 0);

    await onAutofilled(
      filledCount > 0
        ? `Autofilled your profile from "${filename}" (${filledCount} item${filledCount === 1 ? '' : 's'} added). Review and edit any section below.`
        : `Uploaded "${filename}". Your profile already contains the extracted items — review them in the next steps.`,
    );
  }

  async function handleFileSelected(file: File | null) {
    if (!file) return;
    setError('');
    setSummary(null);
    setBusyStage(`Uploading "${file.name}"…`);
    try {
      const uploaded = await resumeApi.upload(file);
      await applyExtractedFactsToProfile(uploaded.resume.id, uploaded.resume.originalFilename);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not upload and autofill from this resume.');
    } finally {
      setBusyStage(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function handleAutofillExisting(resumeId: string, filename: string) {
    setError('');
    setSummary(null);
    setBusyStage(`Reading "${filename}"…`);
    try {
      await applyExtractedFactsToProfile(resumeId, filename);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not autofill from this resume.');
    } finally {
      setBusyStage(null);
    }
  }

  function handleInputChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    void handleFileSelected(file);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (busyStage) return;
    const file = event.dataTransfer.files?.[0] ?? null;
    void handleFileSelected(file);
  }

  const existingResumes = data?.resumes ?? [];
  const primaryResume = existingResumes.find((r) => r.isPrimary) ?? existingResumes[0] ?? null;

  return (
    <div style={{ display: 'grid', gap: 18 }}>
      <div>
        <span className="cs-badge cs-badge-accent">STEP 01 / 08 · RECOMMENDED</span>
        <h2 style={{ marginTop: 10 }}>Autofill your application with your resume</h2>
        <p style={{ color: 'var(--text-secondary)', marginTop: 6 }}>
          Upload your resume (PDF, DOCX, or TXT) to automatically fill your personal details, education, experience,
          projects, skills, and starter preferences. Everything stays locally on your device and can be edited in the
          following steps.
        </p>
      </div>

      {error && (
        <div className="cs-alert cs-alert-error" role="alert">
          <span>{error}</span>
          <button type="button" className="cs-alert-close" onClick={() => setError('')} aria-label="Dismiss error">
            <X size={15} />
          </button>
        </div>
      )}

      {/* Primary Drag-and-Drop Autofill Card */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        style={{
          border: `2px dashed ${dragging ? 'var(--accent)' : 'var(--border-strong, var(--border-subtle))'}`,
          borderRadius: 'var(--radius-md, 12px)',
          background: dragging ? 'var(--accent-soft)' : 'var(--bg-canvas, transparent)',
          padding: '32px 24px',
          textAlign: 'center',
          display: 'grid',
          justifyItems: 'center',
          gap: 12,
          transition: 'border-color 140ms ease, background 140ms ease',
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
          style={{ display: 'none' }}
          onChange={handleInputChange}
          disabled={Boolean(busyStage)}
        />

        <div
          style={{
            width: 48,
            height: 48,
            borderRadius: 12,
            display: 'grid',
            placeItems: 'center',
            background: 'var(--accent-soft)',
            color: 'var(--accent-text)',
          }}
        >
          {busyStage ? <LoaderCircle size={22} className="cs-spin" /> : <Sparkles size={22} />}
        </div>

        <div style={{ maxWidth: 460 }}>
          <strong style={{ fontSize: 15.5, display: 'block' }}>
            {busyStage ? busyStage : 'Drop your resume here or click to autofill'}
          </strong>
          <p className="cs-hint" style={{ marginTop: 4 }}>
            Supports PDF, DOCX, and TXT up to 10 MB. Your file stays 100% local.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center', marginTop: 4 }}>
          <button
            type="button"
            className="cs-btn cs-btn-primary"
            disabled={Boolean(busyStage)}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={15} />
            {busyStage ? 'Autofilling profile…' : 'Upload resume & autofill'}
          </button>

          {primaryResume && !busyStage && (
            <button
              type="button"
              className="cs-btn cs-btn-accent-soft"
              onClick={() => void handleAutofillExisting(primaryResume.id, primaryResume.originalFilename)}
            >
              <FileText size={15} />
              Autofill from {primaryResume.originalFilename}
            </button>
          )}

          <button type="button" className="cs-btn" disabled={Boolean(busyStage)} onClick={onSkip}>
            Skip & fill manually
            <ArrowRight size={14} />
          </button>
        </div>
      </div>

      {/* Autofill Results Breakdown */}
      {summary && (
        <div
          className="cs-form-panel"
          style={{ borderColor: 'var(--accent-border)', display: 'grid', gap: 12 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <CheckCircle2 size={18} style={{ color: 'var(--accent-text)' }} />
              <strong>Autofill complete from {summary.filename}</strong>
            </div>
            <button type="button" className="cs-btn cs-btn-sm cs-btn-primary" onClick={onContinueAfterAutofill}>
              Review & edit autofilled details
              <ArrowRight size={14} />
            </button>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <span className="cs-badge cs-badge-accent">
              Personal: {summary.personalFields.length} field{summary.personalFields.length === 1 ? '' : 's'}
            </span>
            <span className="cs-badge cs-badge-accent">Education: +{summary.educationAdded}</span>
            <span className="cs-badge cs-badge-accent">Experience: +{summary.experienceAdded}</span>
            <span className="cs-badge cs-badge-accent">Projects: +{summary.projectsAdded}</span>
            <span className="cs-badge cs-badge-accent">Skills: +{summary.skillsAdded}</span>
            {summary.starterPrefsAdded && (
              <span className="cs-badge cs-badge-info">Starter preferences pre-filled</span>
            )}
          </div>

          {summary.personalFields.length > 0 && (
            <p className="cs-hint" style={{ margin: 0 }}>
              Autofilled personal fields: {summary.personalFields.join(', ')}. You can review and edit every section in the next steps.
            </p>
          )}
        </div>
      )}

      {/* Optional expandable Resume Manager for inspecting raw text / multiple resumes */}
      <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 12 }}>
        <button
          type="button"
          className="cs-btn cs-btn-ghost cs-btn-sm"
          onClick={() => setShowManager((v) => !v)}
        >
          {showManager ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          {showManager ? 'Hide manual resume manager' : `Manage uploaded resumes (${existingResumes.length}) or review raw extracted facts`}
        </button>

        {showManager && (
          <div style={{ marginTop: 12 }}>
            <ResumeManager onResumesChanged={() => onResumesChanged?.()} />
          </div>
        )}
      </div>
    </div>
  );
}
