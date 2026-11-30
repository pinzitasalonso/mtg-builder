import { NextResponse } from "next/server";
import { jsonBody } from "@/lib/api";
import prisma from "@/lib/prisma";
import { currentUser } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { REPORTS_PER_MATCH, reportTrace } from "@/lib/practice/trace";

export const runtime = "nodejs";

// A problem with a card, reported from its menu at the practice table: the
// card, what the player wrote, and the table's log up to then. It's kept
// with the match's turns (a PracticeTurn row with source "report"), so it
// reads in place when the match is read, and goes when the turns do.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  const id = (await params).id;
  const body = await jsonBody(req);
  const report = reportTrace(body);
  if (!report) return NextResponse.json({ error: "card required" }, { status: 400 });
  const game = await prisma.practiceGame.findFirst({ where: { id, userId: user.id }, select: { id: true } });
  if (!game) return NextResponse.json({ error: "game not found" }, { status: 404 });
  // A match takes so many, and an account so many an hour.
  const had = await prisma.practiceTurn.count({ where: { gameId: id, source: "report" } });
  if (had >= REPORTS_PER_MATCH || !rateLimit(`practice-report:${user.id}`, 40, 60 * 60_000)) {
    return NextResponse.json({ error: "That's a lot of reports. Thanks: we have enough from this match." }, { status: 429 });
  }
  const turn = Number.isInteger(body.turn) && (body.turn as number) > 0 ? Math.min(body.turn as number, 999) : 0;
  await prisma.practiceTurn.create({ data: { gameId: id, turn, source: "report", data: JSON.stringify(report) } });
  return NextResponse.json({ ok: true });
}
