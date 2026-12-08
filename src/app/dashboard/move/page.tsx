import { DashboardView } from "@/components/dashboard-view";

export default async function MoveTicketPage({
  searchParams,
}: {
  searchParams: Promise<{ ticket?: string }>;
}) {
  const { ticket } = await searchParams;
  return <DashboardView section="move" initialTicketKey={ticket} />;
}
