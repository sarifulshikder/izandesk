import { notFound } from 'next/navigation';
import { PORTAL_ROUTE_SEGMENTS } from '@/lib/portal-navigation';
import CustomerPortalPage from '../page';

export function generateStaticParams() {
  return PORTAL_ROUTE_SEGMENTS.map((tab) => ({ tab }));
}

export default async function PortalSectionPage({
  params,
}: {
  params: Promise<{ tab: string }>;
}) {
  const { tab } = await params;
  if (!PORTAL_ROUTE_SEGMENTS.includes(tab)) notFound();
  return <CustomerPortalPage />;
}
