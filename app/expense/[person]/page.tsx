import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getExpenseMeta, hasExpenseAccess, isExpensePinConfigured, type ExpensePayer } from "../../expense-sync";
import { ExpenseMobileClient } from "./expense-mobile-client";

export const dynamic = "force-dynamic";

const PAYER_MAP: Record<string, ExpensePayer> = {
  amit: "Amit",
  aneesh: "Aneesh",
  alaknanda: "Alaknanda",
};

export async function generateMetadata({
  params,
}: {
  params: Promise<{ person: string }>;
}): Promise<Metadata> {
  const { person } = await params;
  const payer = PAYER_MAP[person.toLowerCase()];
  return {
    title: payer ? `${payer} Expense Entry | Subata Realty` : "Expense Entry",
    robots: { index: false, follow: false },
  };
}

export default async function PersonExpensePage({
  params,
}: {
  params: Promise<{ person: string }>;
}) {
  const { person } = await params;
  const payer = PAYER_MAP[person.toLowerCase()];
  if (!payer) notFound();

  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Bangkok" }).format(new Date());
  const pinConfigured = await isExpensePinConfigured();
  const unlocked = await hasExpenseAccess();
  const initialMeta = unlocked ? await getExpenseMeta() : undefined;

  return (
    <ExpenseMobileClient
      payer={payer}
      today={today}
      locked={pinConfigured && !unlocked}
      initialMeta={initialMeta}
    />
  );
}
