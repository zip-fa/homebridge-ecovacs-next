/**
 * Where an account lives: the brand's cloud (Ecovacs or yeedi) and the
 * account's country, which picks the regional servers.
 */

export type BrandName = 'ecovacs' | 'yeedi';

interface AppKey {
  appKey: string;
  secret: string;
}

export interface Brand {
  domain: string;
  appCode: string;
  /** The organisation the portal login is made under */
  org: string;
  /** Signs the requests to the login API */
  loginKey: AppKey;
  /** Signs the request that swaps the account token for an auth code */
  authCodeKey: AppKey;
}

const BRANDS: Record<BrandName, Brand> = {
  ecovacs: {
    domain: 'ecovacs.com',
    appCode: 'global_e',
    org: 'ECOWW',
    loginKey: {
      appKey: '1520391301804',
      secret: '6c319b2a5cd3e66e39159c2e28f2fce9',
    },
    authCodeKey: {
      appKey: '1520391491841',
      secret: '77ef58ce3afbe337da74aa8c5ab963a9',
    },
  },
  yeedi: {
    domain: 'yeedi.com',
    appCode: 'yd_global_e',
    org: 'ECOYDWW',
    loginKey: {
      appKey: '1581917520081',
      secret: 'ed5b3dd9a0253de7d90305d077eb5fee',
    },
    authCodeKey: {
      appKey: '1581923437995',
      secret: '304a71592690995b2bb304e66b5ddee6',
    },
  },
};

const CONTINENTS: Record<string, string> = {
  eu: 'AD AL AT AX BA BE BG BY CH CY CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS IT JE LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM UA UK VA XK',
  as: 'AE AF AM AZ BD BH BN BT CC CX GE HK ID IL IN IO IQ IR JO JP KG KH KP KR KW KZ LA LB LK MM MN MO MV MY NP OM PH PK PS QA SA SG SY TH TJ TM TR TW UZ VN YE',
  na: 'AG AI AW BB BL BM BQ BS BZ CA CR CU CW DM DO GD GL GP GT HN HT JM KN KY LC MF MQ MS MX NI PA PM PR SV SX TC TT US VC VG VI',
};

/** The Ecovacs continent of a country: eu, as, na, or ww for the rest */
export function continentOf(country: string): string {
  const code = country.toUpperCase();

  return (
    Object.keys(CONTINENTS).find((continent) =>
      CONTINENTS[continent].split(' ').includes(code),
    ) ?? 'ww'
  );
}

/** Everything a request to the cloud needs to know about the account's region */
export class Region {
  public readonly brand: Brand;
  public readonly country: string;
  public readonly continent: string;

  constructor(brand: BrandName, country: string) {
    this.brand = BRANDS[brand];
    this.country = country.toUpperCase();
    this.continent = continentOf(this.country);
  }

  private get isChina(): boolean {
    return this.country === 'CN';
  }

  /** The login servers - .cn for China */
  loginHost(kind: 'api' | 'openapi'): string {
    const domain = this.isChina
      ? this.brand.domain.replace('.com', '.cn')
      : this.brand.domain;

    return `https://gl-${this.country.toLowerCase()}-${kind}.${domain}`;
  }

  /** The portal that lists devices and passes commands to them */
  get portal(): string {
    if (this.isChina) {
      return 'https://portal.ecouser.net/api';
    }

    if (this.continent === 'ww') {
      return 'https://portal-ww.ecouser.net/api';
    }

    return `https://api-app.dc-${this.continent}.ww.ecouser.net/api`;
  }

  /** The MQTT broker the robots push their state through */
  get mqttHost(): string {
    return this.isChina ? 'mq.ecouser.net' : `mq-${this.continent}.ecouser.net`;
  }
}
