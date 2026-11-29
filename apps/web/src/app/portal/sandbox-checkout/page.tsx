import SandboxCheckoutClient from './sandbox-checkout-client';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] || '' : value || '';
}

export default async function SandboxCheckoutPage({ searchParams }: { searchParams: SearchParams }) {
  const query = await searchParams;
  return (
    <SandboxCheckoutClient
      paymentRef={first(query.payment_ref)}
      amount={first(query.amount)}
      gateway={first(query.gateway)}
      returnTo={first(query.return_to)}
    />
  );
}
