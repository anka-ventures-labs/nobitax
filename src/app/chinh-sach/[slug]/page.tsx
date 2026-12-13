import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { findPolicy, POLICY_PAGES } from "@/components/policies";
import { PolicyReader } from "@/components/screens/PolicyReader";

export function generateStaticParams() {
  return POLICY_PAGES.map((p) => ({ slug: p.slug }));
}

export const dynamicParams = false;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const page = findPolicy(slug);
  return { title: page ? `${page.title} · Nobitax` : "Nobitax" };
}

export default async function PolicyPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const page = findPolicy(slug);
  if (!page) notFound();
  return (
    <AppShell guard="none">
      <PolicyReader page={page} />
    </AppShell>
  );
}
