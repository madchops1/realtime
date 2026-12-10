// Sites that are never read unless the user unblocks them by hand in the settings page.
// A domain here also covers its subdomains.

const EMAIL = [
  'mail.google.com', 'gmail.com', 'outlook.live.com', 'outlook.office.com', 'outlook.office365.com',
  'mail.yahoo.com', 'mail.aol.com', 'proton.me', 'protonmail.com', 'icloud.com', 'fastmail.com',
  'mail.zoho.com', 'hey.com', 'tuta.com', 'tutanota.com', 'gmx.com', 'gmx.net', 'mail.com',
];

const MONEY = [
  'chase.com', 'bankofamerica.com', 'wellsfargo.com', 'citi.com', 'citibank.com', 'capitalone.com',
  'usbank.com', 'pnc.com', 'tdbank.com', 'td.com', 'truist.com', 'ally.com', 'sofi.com', 'chime.com',
  'schwab.com', 'fidelity.com', 'vanguard.com', 'etrade.com', 'robinhood.com', 'americanexpress.com',
  'discover.com', 'synchrony.com', 'navyfederal.org', 'usaa.com', 'hsbc.com', 'hsbc.co.uk',
  'barclays.co.uk', 'barclays.com', 'lloydsbank.com', 'natwest.com', 'santander.com', 'santander.co.uk',
  'monzo.com', 'revolut.com', 'wise.com', 'n26.com', 'rbc.com', 'rbcroyalbank.com', 'scotiabank.com',
  'bmo.com', 'cibc.com', 'commbank.com.au', 'westpac.com.au', 'anz.com', 'nab.com.au',
  'paypal.com', 'venmo.com', 'cash.app', 'zellepay.com', 'coinbase.com', 'binance.com', 'kraken.com',
  'gemini.com', 'dashboard.stripe.com', 'turbotax.intuit.com', 'quickbooks.intuit.com', 'mint.intuit.com',
  'creditkarma.com', 'experian.com', 'equifax.com', 'transunion.com', 'irs.gov', 'ssa.gov',
];

const HEALTH = [
  'followmyhealth.com', 'kp.org', 'kaiserpermanente.org', 'anthem.com', 'uhc.com', 'myuhc.com',
  'aetna.com', 'cigna.com', 'humana.com', 'bcbs.com', 'healthcare.gov', 'medicare.gov', 'va.gov',
  'teladoc.com', 'onemedical.com', 'zocdoc.com', 'labcorp.com', 'questdiagnostics.com',
  '23andme.com', 'nhs.uk', 'patient.info', 'athenahealth.com', 'healow.com',
];

const ACCOUNT = [
  'accounts.google.com', 'myaccount.google.com', 'passwords.google.com', 'appleid.apple.com',
  'account.apple.com', 'account.microsoft.com', 'login.microsoftonline.com', 'login.live.com',
  '1password.com', 'lastpass.com', 'bitwarden.com', 'dashlane.com', 'keepersecurity.com',
  'okta.com', 'auth0.com', 'duosecurity.com', 'id.me', 'login.gov',
];

const LISTS = [
  ['an email', EMAIL],
  ['a banking or money', MONEY],
  ['a health', HEALTH],
  ['an account-security', ACCOUNT],
];

/** Words in a host name that mark a sensitive site not on the lists above. */
const WORDS = [
  ['an email', /(^|\.)(web)?mail\./],
  ['a banking or money', /bank|creditunion|credit-union/],
  ['a health', /mychart|patientportal|patient-portal|healthrecord/],
];

const covers = (domain, host) => host === domain || host.endsWith(`.${domain}`);

/** "a banking or money" and so on when the host is blocked by default, otherwise undefined. */
export function blockedCategory(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  for (const [category, domains] of LISTS) if (domains.some((d) => covers(d, host))) return category;
  for (const [category, pattern] of WORDS) if (pattern.test(host)) return category;
  return undefined;
}

/** The Chrome permission pattern that stands for "pages on this host". */
export const originPattern = (hostname) => `*://${hostname}/*`;

/** A host name from what a person typed: "https://Example.com/page" becomes "example.com". */
export function cleanHost(input) {
  const text = String(input ?? '').trim().toLowerCase();
  if (!text) return undefined;
  try {
    const host = new URL(text.includes('://') ? text : `https://${text}`).hostname;
    return host.includes('.') || host === 'localhost' ? host : undefined;
  } catch {
    return undefined;
  }
}
