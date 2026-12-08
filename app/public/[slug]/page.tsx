import PublicFormClient from "./PublicFormClient";

export const dynamic = "force-dynamic";

export default async function PublicFormPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ track?: string }>;
}) {
  const { slug } = await params;
  const { track } = await searchParams;
  return <PublicFormClient slug={slug} initialTrack={track || ""} />;
}
