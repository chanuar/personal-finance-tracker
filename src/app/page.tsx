import { getSetupStatus } from '../server/setup';
import { readBanks } from './banking';
import Dashboard from './pulso/dashboard';
import Setup from './setup';

export const dynamic = 'force-dynamic';

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  if (params.settings || params.result) return <Setup searchParams={searchParams} />;
  let sync = false;
  let showDashboard = false;
  try {
    const { configured, keyCount, ready } = getSetupStatus();
    showDashboard = ready;
    sync =
      ready &&
      process.env.LOCAL_BANK_HTTPS === '1' &&
      configured &&
      keyCount === 1 &&
      readBanks().some((bank) => bank.linked);
  } catch {
    sync = false;
  }
  return showDashboard ? <Dashboard sync={sync} /> : <Setup />;
}
