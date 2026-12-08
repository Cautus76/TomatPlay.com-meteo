import type { LanguagePack } from './translations';
import { LANGUAGE_PACKS } from './translations';

export const COUNTRY_TO_LOCALE: Record<string, string> = {
  // Central & Eastern Europe
  CZ: 'cs-CZ',
  SK: 'sk-SK',
  PL: 'pl-PL',
  DE: 'de-DE',
  AT: 'de-AT',
  CH: 'de-CH',
  LI: 'de-CH',
  HU: 'hu-HU',
  HR: 'hr-HR',
  UA: 'uk-UA',
  // English-speaking countries & territories
  US: 'en-US',
  PR: 'en-US',
  VI: 'en-US',
  GU: 'en-US',
  GB: 'en-GB',
  UK: 'en-GB',
  IM: 'en-GB',
  JE: 'en-GB',
  GG: 'en-GB',
  GI: 'en-GB',
  AU: 'en-AU',
  CA: 'en-CA',
  NZ: 'en-NZ',
  IE: 'en-IE',
  ZA: 'en-GB',
  SG: 'en-GB',
  IN: 'en-GB',
  PH: 'en-US',
  MY: 'en-GB',
  KE: 'en-GB',
  NG: 'en-GB',
  // Western & Southern Europe
  FR: 'fr-FR',
  MC: 'fr-FR',
  LU: 'fr-FR',
  BE: 'nl-BE',
  NL: 'nl-NL',
  SR: 'nl-NL',
  IT: 'it-IT',
  SM: 'it-IT',
  VA: 'it-IT',
  ES: 'es-ES',
  AD: 'es-ES',
  PT: 'pt-PT',
  BR: 'pt-BR',
  AO: 'pt-PT',
  MZ: 'pt-PT',
  CV: 'pt-PT',
  // Latin America
  MX: 'es-419',
  AR: 'es-419',
  CO: 'es-419',
  CL: 'es-419',
  PE: 'es-419',
  VE: 'es-419',
  EC: 'es-419',
  UY: 'es-419',
  PY: 'es-419',
  BO: 'es-419',
  CR: 'es-419',
  PA: 'es-419',
  DO: 'es-419',
  GT: 'es-419',
  HN: 'es-419',
  SV: 'es-419',
  NI: 'es-419',
  CU: 'es-419',
  // Nordic
  NO: 'nb-NO',
  SJ: 'nb-NO',
  SE: 'sv-SE',
  DK: 'da-DK',
  FO: 'da-DK',
  GL: 'da-DK',
  FI: 'fi-FI',
  AX: 'fi-FI',
  // Turkey & East Asia
  TR: 'tr-TR',
  CY: 'tr-TR',
  JP: 'ja-JP',
  KR: 'ko-KR',
  CN: 'zh-CN',
  TW: 'zh-TW',
  HK: 'zh-TW',
  MO: 'zh-TW',
};

export const TIMEZONE_TO_COUNTRY: Record<string, string> = {
  'Europe/Prague': 'CZ',
  'Europe/Bratislava': 'SK',
  'Europe/Warsaw': 'PL',
  'Europe/Berlin': 'DE',
  'Europe/Busingen': 'DE',
  'Europe/Vienna': 'AT',
  'Europe/Zurich': 'CH',
  'Europe/Vaduz': 'LI',
  'Europe/London': 'GB',
  'Europe/Belfast': 'GB',
  'Europe/Dublin': 'IE',
  'Europe/Paris': 'FR',
  'Europe/Monaco': 'MC',
  'Europe/Luxembourg': 'LU',
  'Europe/Brussels': 'BE',
  'Europe/Amsterdam': 'NL',
  'Europe/Madrid': 'ES',
  'Atlantic/Canary': 'ES',
  'Europe/Rome': 'IT',
  'Europe/Lisbon': 'PT',
  'Atlantic/Azores': 'PT',
  'Atlantic/Madeira': 'PT',
  'Europe/Oslo': 'NO',
  'Europe/Stockholm': 'SE',
  'Europe/Copenhagen': 'DK',
  'Europe/Helsinki': 'FI',
  'Europe/Budapest': 'HU',
  'Europe/Zagreb': 'HR',
  'Europe/Kyiv': 'UA',
  'Europe/Istanbul': 'TR',
  'Asia/Tokyo': 'JP',
  'Asia/Seoul': 'KR',
  'Asia/Shanghai': 'CN',
  'Asia/Chongqing': 'CN',
  'Asia/Taipei': 'TW',
  'Asia/Hong_Kong': 'HK',
  'Pacific/Auckland': 'NZ',
  'America/New_York': 'US',
  'America/Chicago': 'US',
  'America/Denver': 'US',
  'America/Los_Angeles': 'US',
  'America/Phoenix': 'US',
  'America/Anchorage': 'US',
  'America/Detroit': 'US',
  'America/Indiana/Indianapolis': 'US',
  'Pacific/Honolulu': 'US',
  'America/Toronto': 'CA',
  'America/Vancouver': 'CA',
  'America/Edmonton': 'CA',
  'America/Winnipeg': 'CA',
  'America/Halifax': 'CA',
  'America/St_Johns': 'CA',
  'America/Montreal': 'CA',
  'America/Sao_Paulo': 'BR',
  'America/Rio_Branco': 'BR',
  'America/Manaus': 'BR',
  'America/Mexico_City': 'MX',
  'America/Cancun': 'MX',
  'America/Monterrey': 'MX',
  'America/Tijuana': 'MX',
  'America/Argentina/Buenos_Aires': 'AR',
  'America/Bogota': 'CO',
  'America/Santiago': 'CL',
  'America/Lima': 'PE',
};

export function inferCountryCode(
  countryCode?: string,
  timeZone?: string,
): string {
  const cc = (countryCode || '').trim().toUpperCase();
  if (cc && cc.length === 2) return cc;

  if (timeZone) {
    if (TIMEZONE_TO_COUNTRY[timeZone]) {
      return TIMEZONE_TO_COUNTRY[timeZone];
    }
    if (timeZone.startsWith('Australia/')) return 'AU';
    if (timeZone.startsWith('US/')) return 'US';
    if (timeZone.startsWith('Canada/')) return 'CA';
    if (timeZone.startsWith('Brazil/')) return 'BR';
  }
  return '';
}

export function resolveLocaleForLocation(params: {
  countryCode?: string;
  timeZone?: string;
  region?: string;
  preference?: string;
}): { locale: string; pack: LanguagePack; countryCode: string } {
  const { countryCode, timeZone, region, preference } = params;
  const resolvedCountry = inferCountryCode(countryCode, timeZone);

  if (preference && preference !== 'auto' && LANGUAGE_PACKS[preference]) {
    return {
      locale: preference,
      pack: LANGUAGE_PACKS[preference],
      countryCode: resolvedCountry,
    };
  }

  // Regional nuances inside multi-lingual countries
  const regionLower = (region || '').toLowerCase();
  if (resolvedCountry === 'CA' && (regionLower.includes('québec') || regionLower.includes('quebec'))) {
    return {
      locale: 'fr-CA',
      pack: LANGUAGE_PACKS['fr-CA'],
      countryCode: resolvedCountry,
    };
  }
  if (resolvedCountry === 'BE' && (regionLower.includes('wallon') || regionLower.includes('bruxelles') || regionLower.includes('brussel'))) {
    return {
      locale: 'fr-BE',
      pack: LANGUAGE_PACKS['fr-BE'],
      countryCode: resolvedCountry,
    };
  }
  if (resolvedCountry === 'CH' && (regionLower.includes('genève') || regionLower.includes('geneva') || regionLower.includes('vaud'))) {
    return {
      locale: 'fr-CH',
      pack: LANGUAGE_PACKS['fr-CH'],
      countryCode: resolvedCountry,
    };
  }

  const mappedLocale = resolvedCountry ? COUNTRY_TO_LOCALE[resolvedCountry] : undefined;
  if (mappedLocale && LANGUAGE_PACKS[mappedLocale]) {
    return {
      locale: mappedLocale,
      pack: LANGUAGE_PACKS[mappedLocale],
      countryCode: resolvedCountry,
    };
  }

  // Fallback for any other country worldwide: British English for international, US English for Americas
  const isAmericas = Boolean(timeZone?.startsWith('America/'));
  const fallbackLocale = isAmericas ? 'en-US' : 'en-GB';
  return {
    locale: fallbackLocale,
    pack: LANGUAGE_PACKS[fallbackLocale],
    countryCode: resolvedCountry,
  };
}

const LANGUAGE_PREF_KEY = 'tomatplay_meteo_lang_v1';

export function loadLanguagePreference(): string {
  if (typeof window === 'undefined') return 'auto';
  try {
    const val = window.localStorage.getItem(LANGUAGE_PREF_KEY);
    if (!val || val === 'auto' || LANGUAGE_PACKS[val]) {
      return val || 'auto';
    }
    return 'auto';
  } catch {
    return 'auto';
  }
}

export function saveLanguagePreference(pref: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LANGUAGE_PREF_KEY, pref);
  } catch {
    // Ignore storage errors
  }
}
