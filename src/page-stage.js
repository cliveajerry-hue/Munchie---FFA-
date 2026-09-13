/*
 * Infer which signup step the page is on from the DOM snapshot.
 * Keeps Haiku from suggesting password/name fields that are not visible yet.
 */

export function inferPageStage(digest) {
  const inputs = digest.inputs || [];
  const buttons = digest.buttons || [];
  const links = digest.links || [];

  const types = {
    email: inputs.some((i) => i.type === 'email' || /email/i.test(i.label || '')),
    password: inputs.some((i) => i.type === 'password'),
    firstName: inputs.some((i) =>
      /first\s*name|given-name/i.test(`${i.label} ${i.autocomplete} ${i.name}`)
    ),
    lastName: inputs.some((i) =>
      /last\s*name|family-name|surname/i.test(`${i.label} ${i.autocomplete} ${i.name}`)
    ),
  };

  const emptyInputs = inputs
    .filter((i) => i.empty && i.type !== 'checkbox' && i.type !== 'hidden')
    .map((i) => i.label || i.type || i.name)
    .filter(Boolean);

  const uncheckedBoxes = inputs
    .filter((i) => i.type === 'checkbox' && i.checked === false)
    .map((i) => i.label || 'checkbox')
    .filter(Boolean);

  const pendingLegalLinks = links
    .filter((l) => /terms|privacy|rewards|conditions|notice|policy/i.test(l.text) && !l.done)
    .map((l) => l.text);

  const proceedButtons = buttons.filter((b) =>
    /sign up|log in|sign in|continue|next|submit|create account|register/i.test(b)
  );

  let stage = 'unknown';
  let instruction =
    'Plan ONLY for controls in this snapshot. Never suggest fields absent from inputs[].';

  if (types.email && !types.password && !types.firstName && !types.lastName) {
    stage = 'email-only';
    const emailEmpty = inputs.some(
      (i) => (i.type === 'email' || /email/i.test(i.label || '')) && i.empty
    );
    instruction = emailEmpty
      ? 'This screen is EMAIL ONLY. Fill Email if empty:true in inputs[], then click proceed (Sign Up / Log In / Continue). Do NOT use fill_password, First name, or Last name — they are not on this page yet.'
      : 'Email is already filled on this screen. Click proceed (Sign Up / Log In / Continue) only. Password and name fields are not visible yet.';
  } else if (types.email && types.password && !types.firstName && !types.lastName) {
    stage = 'email-password';
    instruction =
      'Email and password are on this screen. Fill only empty fields in inputs[]. Use fill_password only because password is visible. Then legal links/checkboxes if listed, then proceed.';
  } else if (types.firstName || types.lastName) {
    stage = 'profile-fields';
    instruction =
      'Name fields are visible. Fill only empty inputs[] entries, then legal links/checkboxes if listed, then proceed.';
  } else if (pendingLegalLinks.length && !types.email) {
    stage = 'legal-consent';
    instruction = 'Finish pending legal links and checkboxes on this screen, then proceed.';
  }

  return {
    stage,
    instruction,
    emptyInputs,
    uncheckedBoxes,
    pendingLegalLinks,
    proceedButtons,
    visibleFieldTypes: types,
  };
}

export function inputStructureSignature(inputs = []) {
  return [...inputs]
    .map((i) => `${i.type}:${i.label}:${i.name}`)
    .sort()
    .join('|');
}

export function domChangedSignificantly(prev, next) {
  if (!prev || !next) return true;
  if (prev.url !== next.url) return true;
  if (prev.pageStage?.stage !== next.pageStage?.stage) return true;
  if (inputStructureSignature(prev.inputs) !== inputStructureSignature(next.inputs)) {
    return true;
  }
  return false;
}

export function filterStepsForSnapshot(steps, digest, options = {}) {
  const stage = inferPageStage(digest);
  const inputs = digest.inputs || [];
  const hasPassword = stage.visibleFieldTypes.password;
  const hasFirst = stage.visibleFieldTypes.firstName;
  const hasLast = stage.visibleFieldTypes.lastName;
  const hasEmail = stage.visibleFieldTypes.email;
  const emailEmpty = inputs.some(
    (i) => (i.type === 'email' || /email/i.test(i.label || '')) && i.empty
  );
  const linkTexts = new Set((digest.links || []).map((l) => l.text.toLowerCase()));

  return (steps || []).filter((step) => {
    if (!step?.action) return false;

    if (options.emailFillOnly && emailEmpty) {
      if (step.action === 'click' || step.action === 'click_link' || step.action === 'check') {
        console.log(`  [haiku] Dropping ${step.action} — email must be filled first.`);
        return false;
      }
    }

    if (step.action === 'fill_password' && !hasPassword) {
      console.log('  [haiku] Dropping fill_password — no password field on this page.');
      return false;
    }

    if (step.action === 'click_input' || step.action === 'type') {
      const t = String(step.target || '').toLowerCase();
      if (/password|confirm/.test(t) && !hasPassword) {
        console.log(`  [haiku] Dropping ${step.action} "${step.target}" — password not on page.`);
        return false;
      }
      if (/first|given/.test(t) && !hasFirst) {
        console.log(`  [haiku] Dropping ${step.action} "${step.target}" — first name not on page.`);
        return false;
      }
      if (/last|family|surname/.test(t) && !hasLast) {
        console.log(`  [haiku] Dropping ${step.action} "${step.target}" — last name not on page.`);
        return false;
      }
      if (/e-?mail/.test(t) && !hasEmail) {
        console.log(`  [haiku] Dropping ${step.action} "${step.target}" — email not on page.`);
        return false;
      }
    }

    if (step.action === 'click_link') {
      const target = String(step.target || '').toLowerCase();
      const matched = [...linkTexts].some((text) => text.includes(target) || target.includes(text));
      if (!matched) {
        console.log(`  [haiku] Dropping click_link "${step.target}" — not in links[].`);
        return false;
      }
    }

    if (stage.stage === 'email-only') {
      if (step.action === 'click_link' || step.action === 'check') {
        console.log(`  [haiku] Dropping ${step.action} on email-only step — proceed after email first.`);
        return false;
      }
    }

    return true;
  });
}
