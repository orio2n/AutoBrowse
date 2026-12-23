import { logo, type Logo, type LogoId } from './logos';

/** Sites offered in Accounts → Add an account: their address and sign-in page are filled in. */
export interface Service {
  name: string;
  site: string;
  loginUrl: string;
  logo: LogoId;
}

export const SERVICES: Service[] = [
  {
    name: 'Instagram',
    site: 'instagram.com',
    loginUrl: 'https://www.instagram.com/accounts/login/',
    logo: 'instagram',
  },
  {
    name: 'Facebook',
    site: 'facebook.com',
    loginUrl: 'https://www.facebook.com/login/',
    logo: 'facebook',
  },
  { name: 'X', site: 'x.com', loginUrl: 'https://x.com/i/flow/login', logo: 'x' },
  {
    name: 'LinkedIn',
    site: 'linkedin.com',
    loginUrl: 'https://www.linkedin.com/login',
    logo: 'linkedin',
  },
  {
    name: 'TikTok',
    site: 'tiktok.com',
    loginUrl: 'https://www.tiktok.com/login/phone-or-email/email',
    logo: 'tiktok',
  },
  {
    name: 'Reddit',
    site: 'reddit.com',
    loginUrl: 'https://www.reddit.com/login/',
    logo: 'reddit',
  },
  {
    name: 'Pinterest',
    site: 'pinterest.com',
    loginUrl: 'https://www.pinterest.com/login/',
    logo: 'pinterest',
  },
  {
    name: 'Discord',
    site: 'discord.com',
    loginUrl: 'https://discord.com/login',
    logo: 'discord',
  },
  { name: 'GitHub', site: 'github.com', loginUrl: 'https://github.com/login', logo: 'github' },
  {
    name: 'Netflix',
    site: 'netflix.com',
    loginUrl: 'https://www.netflix.com/login',
    logo: 'netflix',
  },
];

/** Only for the exact site: a look-alike address must not get the real logo. */
export function siteLogo(site: string): Logo | undefined {
  const service = SERVICES.find((s) => s.site === site);
  return service && logo(service.logo);
}
