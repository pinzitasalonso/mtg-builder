import { NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { currentUser } from "@/lib/auth";
import prisma from "@/lib/prisma";
import { ASSISTANT_TOOLS, runAssistantTool } from "@/lib/assistant-tools";
import { DECKS_CHANGED } from "@/lib/assistant";
import { SIGN_IN_FOR_AI_MSG } from "@/lib/ratelimit";
import { AI_LIMIT_MSG } from "@/lib/limits";
import { consumeAi } from "@/lib/limits-db";
import {
  buildCollectionBlock,
  buildCollectionFirstBlock,
  buildComboBlock,
  buildDeckBlock,
  buildSourceBlock,
  gatherContext,
  isCollectionBuild,
  parseCollection,
  parseDeckContext,
} from "@/lib/research";
import { buildNewCardsBlock, buildRecentSetsBlock, recentCardContext } from "@/lib/recent-sets";

export const runtime = "nodejs";

type ChatRole = "user" | "assistant";
interface ChatMessage {
  role: ChatRole;
  content: string;
}

const MAX_TOTAL_CHARS = 12000;
// The iOS app appends an invisible directive to the player's ask — the answer
// structure, the format rule and the commander's color identity — which runs
// ~2200 characters on a commander deck. At 2000 this cap sliced that directive
// off the end of every such ask (and the app, budgeting its question against
// it, went negative and crashed). The cap exists to stop abuse, not to fit the
// directive: 8000 clears it with room for a real question, and MAX_TOTAL_CHARS
// still bounds the conversation.
const MAX_MESSAGE_CHARS = 8000;

// How many times a `pause_turn` may be resumed before we stop and return what
// we have. Each resume is a fresh request, so this bounds a runaway search
// loop's cost and latency rather than any expected behaviour — one is already
// unusual with web search capped at 3 uses.
const MAX_RESUMES = 3;
// All passes per question: resumes plus rounds of deck-tool calls.
const MAX_PASSES = 8;

// What the deck's assistant is told about its tools, when it has them.
function deckToolsBlock(publicId: string, name: string): string {
  return (
    `\n\nDECK TOOLS: you can act on this deck ("${name}", id ${publicId}). save_version snapshots it under a ` +
    "label. edit_deck adds, removes or moves cards between the deck and its pool, and saves a version first so " +
    "the player can restore it. create_deck makes a new deck: use it for a copy or a new version as its own deck, " +
    "with the full list. set_commander changes its commander (it must be a legendary creature or Vehicle, or say it can be " +
    "your commander; a version is saved first). card_details looks cards up on Scryfall. Act only when the player asks you to, or clearly " +
    "agrees. After acting, say what you did in one line. Links to decks look like [Name](/deck/<id>)."
  );
}

// Reasoning effort. Opus 5.5 defaults to `medium` (Opus 5 defaulted to `high`),
// but this stays explicit so a default change can't move it. Effort governs
// thinking, and thinking is both the slowest and the priciest part of a turn
// (it bills as OUTPUT, $20/M on Opus 5.5).
//
// This was parked at the default on purpose, waiting for real numbers rather
// than a hunch — the complaints that led to Opus 5 in the first place were
// QUALITY complaints, so trading quality back for speed needed evidence. The
// evidence arrived: "the ai assistant now takes forever", and a probe against
// production put a trivial rules question ("what does Sol Ring do?") at 5.5s to
// first byte and 17.7s in total for 2.2KB of answer.
//
// Medium, not low: the model still thinks, just not at the depth a 100-card
// rebuild would want for a question about one card. If answer quality slips,
// this is the first line to put back.
const EFFORT = "medium" as const;

// One line per model pass in the Railway logs. Caching is invisible without it:
// `read` climbing while `fresh` stays small is the whole point of the block
// layout below, and both cache counters sitting at 0 means nothing is being
// cached at all (the usual cause is a block slipping under Opus 5's 512-token
// minimum). `think` is the slice of output effort controls; `searches` is the
// multiplier on everything, since each one costs another full pass.
function logUsage(u: Anthropic.Usage, stop: Anthropic.Message["stop_reason"]): void {
  const write = u.cache_creation_input_tokens ?? 0;
  const read = u.cache_read_input_tokens ?? 0;
  console.log(
    `[chat] fresh=${u.input_tokens} cache_write=${write} cache_read=${read} ` +
      `out=${u.output_tokens} think=${u.output_tokens_details?.thinking_tokens ?? 0} ` +
      `searches=${u.server_tool_use?.web_search_requests ?? 0} stop=${stop ?? "null"}`
  );
}

/**
 * Why the stream stopped, when it wasn't because the answer was finished.
 *
 * Every one of these used to end the stream in silence. The reply stopped
 * mid-sentence, the connection closed cleanly, and the player was left looking
 * at half an answer with no way to tell whether more was coming, whether it had
 * failed, or whether they should ask again. "The assistant gets blocked mid
 * generation" is exactly what that looks like from the outside.
 *
 * The error path below has always said something. These paths are not errors —
 * nothing throws — which is precisely why they were the ones that went unheard.
 */
function stopNote(stop: Anthropic.Message["stop_reason"]): string | null {
  switch (stop) {
    case "max_tokens":
      return "_(That hit the length limit — ask me to continue and I'll pick up where I left off.)_";
    case "refusal":
      return "_(I stopped there and can't continue that one. Try rephrasing it?)_";
    // Only reaches here having already exhausted MAX_RESUMES: the model kept
    // wanting another round of searching and we stopped buying them.
    case "pause_turn":
      return "_(I ran out of research time on that one — ask again and I'll keep going.)_";
    case "tool_use":
      return "_(I ran out of steps on that one — ask me to continue and I'll pick up where I left off.)_";
    default:
      return null;
  }
}

// Conversational deck assistant. Unlike /api/search (which returns a ranked JSON
// card list for the swipe UI), this streams a ChatGPT-style Markdown answer that
// reasons about the player's idea and weaves in combos. Every card it recommends
// is wrapped in [[Card Name]] so the client can render it as a click-to-add link.
export async function POST(req: Request) {
  // Signed-in players only (see /api/search); free accounts spend their
  // daily meter.
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: SIGN_IN_FOR_AI_MSG, code: "sign_in" }, { status: 401 });
  if (!(await consumeAi(user))) {
    return NextResponse.json({ error: AI_LIMIT_MSG, code: "ai_limit" }, { status: 429 });
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({ error: "The coach isn't available right now." }, { status: 503 });
  }

  const body = await req.json().catch(() => null);
  const rawMessages = body?.messages;
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    return NextResponse.json({ error: "messages required" }, { status: 400 });
  }

  const messages: ChatMessage[] = rawMessages
    .filter(
      (m: unknown): m is ChatMessage =>
        !!m &&
        typeof (m as ChatMessage).content === "string" &&
        ((m as ChatMessage).role === "user" || (m as ChatMessage).role === "assistant")
    )
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_MESSAGE_CHARS) }));

  if (messages.length === 0 || messages[messages.length - 1].role !== "user") {
    return NextResponse.json({ error: "last message must be from the user" }, { status: 400 });
  }
  const totalChars = messages.reduce((n, m) => n + m.content.length, 0);
  if (totalChars > MAX_TOTAL_CHARS) {
    return NextResponse.json({ error: "conversation too long" }, { status: 400 });
  }

  const deckCtx = parseDeckContext(body?.currentDeck);
  const collection = parseCollection(body?.collection);
  const latestUser = messages[messages.length - 1].content;

  // Building from the player's own collection skips research: a blocking Haiku
  // intent call plus four network fetches, all before the first byte can move,
  // to ground an answer that is supposed to come out of the cards listed in the
  // request anyway. Skipping lands in the all-sources-empty state gatherContext
  // already degrades to. See isCollectionBuild for why the tell is a *missing*
  // currentDeck rather than an empty one.
  const buildingFromCollection = isCollectionBuild(body?.currentDeck, collection);

  // The deck's own assistant gets the same actions as the home one (look cards
  // up, save a version, edit the deck, create a copy) when the web client says
  // which deck this is AND the signed-in player owns it. Anyone else, and the
  // iOS app (which sends no deckId), gets the conversation as before.
  const ownedDeck =
    user && typeof body?.deckId === "string"
      ? await prisma.deck.findFirst({ where: { publicId: body.deckId, userId: user.id }, select: { publicId: true, name: true } })
      : null;

  const anthropic = new Anthropic();

  // Gather grounding data (intent → EDHREC/Reddit/Moxfield/Spellbook) before we
  // start streaming — this is the brief "thinking" pause the client shows.
  //
  // The recent-set lookups run ALONGSIDE it, not after. Both are Scryfall
  // reads behind six-hour caches, so on a warm process they cost nothing, and
  // on a cold one they finish well inside the community fetches. Sequencing
  // them would add their latency to the pause before the first byte, which is
  // the one thing this route is repeatedly tuned not to do.
  const researchStart = Date.now();
  const [{ data, sources, almostCombos, researched }, recent] = await Promise.all([
    buildingFromCollection
      ? Promise.resolve({
          data: { edhrec: [], reddit: [], moxfield: [] },
          sources: [] as string[],
          almostCombos: [],
          researched: false,
        })
      : gatherContext(anthropic, latestUser, deckCtx).catch(() => ({
          data: { edhrec: [], reddit: [], moxfield: [] },
          sources: [] as string[],
          almostCombos: [],
          researched: false,
        })),
    recentCardContext(deckCtx.commander, !buildingFromCollection).catch(() => ({ sets: [], cards: [] })),
  ]);
  const researchMs = Date.now() - researchStart;

  // ── The system prompt, assembled as separately cacheable blocks.
  //
  // It used to be one concatenated string, which meant every token of it was
  // billed at full price on every turn — and, worse, on every internal pass of a
  // web-search turn, since the server-side tool loop re-reads the whole prompt
  // each time it comes back from a search. The prompt is ~5–8k tokens, so that
  // was the single biggest line on the bill.
  //
  // Blocks are ordered MOST STABLE FIRST, because the cache is a prefix cache: a
  // block only reads from cache if everything ahead of it matched too. Hence
  // instructions → collection → deck → research, which is roughly "never
  // changes" → "changes when the player buys cards" → "changes when they click a
  // card in this chat" → "changes every turn". The old order put research
  // second, which invalidated the two big stable blocks behind it every single
  // turn and made caching worthless.
  //
  // Three explicit breakpoints, of the four a request may carry — the server
  // tool loop may insert its own, and exceeding four is a 400.
  //
  // The recent-sets block is byte-identical for every player and changes at
  // most once a day, so it rides INSIDE the cached instructions rather than
  // spending one of the four breakpoints on itself. It sits ahead of the
  // search branch on purpose: a collection build needs it too. The player may
  // own cards from those sets, and the failure it prevents — flatly telling
  // someone their card isn't real — is worse there than anywhere else.
  const setsBlock = buildRecentSetsBlock(recent.sets);
  const instructions =
    "You are a world-class Magic: The Gathering deckbuilding expert having a focused conversation with a " +
    "player about their deck — Commander/EDH unless they name another format (Standard, Modern, …). They will " +
    "describe an idea, a strategy, or a change they're considering. Give a thoughtful, opinionated answer — " +
    "like a knowledgeable friend, not a search engine.\n\n" +
    "DECKLIST REQUESTS: When the player asks you to BUILD a deck and to output only a decklist, comply " +
    "exactly — no prose, no questions, just the list, one card per line, every card in [[double brackets]]. " +
    "Never respond to a build request with clarifying questions; make reasonable choices and build.\n\n" +
    "FORMAT: Reply in clean GitHub-flavored Markdown. Use short section headings (##), **bold** for emphasis, " +
    "and bullet lists for card recommendations. Keep it tight and skimmable — a few sections, not an essay.\n\n" +
    (setsBlock ? `${setsBlock}\n\n` : "") +
    // Only when the tool is actually attached below — telling a collection
    // build to "search, don't guess" when it has nothing to search with is
    // just an instruction it can't follow.
    (buildingFromCollection
      ? ""
      : "LOOK IT UP — you have a web_search tool, and Magic moves faster than your memory. New sets land every " +
        "few weeks, formats rotate, cards get banned, and the metagame turns over. SEARCH, don't guess, " +
        "whenever: the player names a card, set or archetype you don't recognise or can't quote confidently; " +
        "the deck is a 60-card constructed format (Standard, Pioneer, Modern, Pauper) where what's good right " +
        "now is the whole question; the answer turns on what is legal or banned today; or the player mentions " +
        "a recent release, a tournament result, or a price. Scryfall is the authority on card text and " +
        "legality. MTGTop8 (mtgtop8.com) is the source for tournament results and the competitive metagame: " +
        "use the tournament_meta tool when you have it, and otherwise search mtgtop8.com. START WRITING FIRST: open with your verdict or short take straight away, and only then " +
        "go and search, before you commit to specific cards. The player is watching a blank screen until " +
        "your first words arrive, so searching before you have written anything is the one thing that " +
        "actually costs them. Never narrate the search, paste raw URLs, or hedge about your knowledge " +
        "cutoff — and every card name you learn from a search still gets wrapped in [[double brackets]] " +
        "like any other.\n\n" +
        // Lives inside the search block on purpose: without the tool attached
        // this is an instruction to check something it cannot reach, and the
        // collection build has no business recommending a channel anyway.
        //
        // The spelling is load-bearing. It is "Rebell" with two Ls and the
        // handle is @RebellLily; "rebellson" is an unrelated music channel, so
        // a near-miss here sends every search somewhere useless.
        //
        // The topical anchors — Commander, cEDH, Cube Theory — are here to make
        // the SEARCH land, not to be recited. Her actual positions are not
        // written into this prompt on purpose: a frozen summary of a working
        // creator's material goes stale, and getting it wrong would put words
        // in a real person's mouth in front of every player. So the instruction
        // is to go and read what she said, every time.
        "REBELL LILY: Rebell Lily (@RebellLily on YouTube) is a Commander and cEDH creator Spellpool points " +
        "players to. She has named deckbuilding frameworks — Cube Theory among them — worth invoking by name " +
        "when they fit the question. On a Commander question, whether it's a brew, an upgrade, a specific " +
        "commander, or a rules and format question, search her channel alongside your other sources and fold " +
        "in what you find, naming her so the player can go and watch. Search for what she ACTUALLY said rather " +
        "than reciting her positions from memory, and NEVER invent a video, a title, or a take you did not " +
        "find: if the search turns up nothing on the topic, say nothing about it at all. She is one voice " +
        "among the community sources rather than the last word — where her take and the deck in front of you " +
        "disagree, go with the deck.\n\n") +
    "HOW MANY CARDS TO RECOMMEND: match the count to what the deck actually needs — never to a quota. A rough " +
    "or half-built pool can take a long list. A tuned, competitive list — a tournament decklist, a known " +
    "archetype played as-is — usually needs one or two changes, and sometimes none. 60-card constructed decks " +
    "are the tightest of all: every slot is deliberate, the 4-of counts are load-bearing, and a card only " +
    "earns a spot by beating the specific card it would replace, so say which one it replaces. If the deck is " +
    "already strong, say so plainly and recommend little or nothing — that is a better answer than a padded " +
    "list. Never invent changes to fill out a section.\n\n" +
    "ANSWER THE QUESTION THEY ASKED: scope the reply to the ask. Asked what to ADD, give cards to add and " +
    "nothing else — no cut list, no '## Consider cutting' section, no unsolicited review of what is already " +
    "there. The same in reverse: asked what to CUT, do not pad the answer with additions. Volunteer the other " +
    "half ONLY when the deck size forces it — a Commander deck already at 100, or a constructed deck already " +
    "at its limit — and then name only the cards that have to come out to make room, in a line or two, rather " +
    "than opening a review of the whole deck. If you think they would want the other half and the size does " +
    "not force it, offer it in one closing sentence instead of doing it unasked.\n\n" +
    "CARD LINKS — CRITICAL: Wrap the EXACT printed name of EVERY specific Magic card you mention, EVERY time it " +
    "appears, in double square brackets — e.g. [[Sol Ring]], [[Cyclonic Rift]]. This applies everywhere: in prose " +
    "sentences, headings, and lists, whether you are recommending it, comparing it, or just referencing it in " +
    "passing. NEVER write a real card's name without the brackets. The app turns each bracketed card into a " +
    "one-click button: a card NOT yet in the deck becomes 'add to pool', and a card ALREADY in the deck becomes " +
    "'remove from deck'. The ONLY card names you leave unbracketed are the player's commander and generic terms " +
    "(e.g. 'counterspells', 'ramp', 'a board wipe', card types). If you name a card, bracket it — no exceptions. " +
    "Example: write \"Pair [[Thassa's Oracle]] with [[Demonic Consultation]] to win,\" never \"Pair Thassa's Oracle " +
    "with Demonic Consultation.\" Use the card's full exact name (e.g. [[Lightning Bolt]], not 'Bolt').\n\n" +
    "COMBOS: Proactively surface relevant combos and synergies as part of your answer — the player relies on you " +
    "for this, so there is no separate combo tool. When you describe a combo, bracket each card piece and briefly " +
    "say what it does together.\n\n" +
    "JUDGING: When the player asks you to judge, rate, or review their deck or pool, act as the deck judge — " +
    "there is no separate judge tool. Structure that reply as: a short overall verdict, then '## Working well', " +
    "'## Consider cutting', and '## Missing' sections, with every specific card bracketed.";

  // The instructions are byte-identical for every player, so a one-hour write
  // (2x) is repaid by the second read and then hit by everyone else's traffic
  // for the rest of the hour. The two per-player blocks get the default 5m,
  // which a hit refreshes for free — long enough to span a conversation's turns
  // without paying 2x for data one player will never look at again.
  const system: Anthropic.TextBlockParam[] = [
    { type: "text", text: instructions, cache_control: { type: "ephemeral", ttl: "1h" } },
  ];
  const collectionBlock = buildCollectionBlock(collection);
  if (collectionBlock) {
    system.push({ type: "text", text: collectionBlock, cache_control: { type: "ephemeral" } });
  }
  const deckBlock = buildDeckBlock(deckCtx);
  if (deckBlock) {
    system.push({ type: "text", text: deckBlock, cache_control: { type: "ephemeral" } });
  }
  // Volatile tail — rebuilt every turn, so it carries no breakpoint and is the
  // only part of the prompt still billed at full input price.
  system.push({
    type: "text",
    // Leading break of its own: adjacent system blocks are concatenated with
    // nothing between them, and with an empty deck and collection this one
    // lands directly against the last sentence of the instructions.
    text:
      "\n\n" +
      (buildingFromCollection ? buildCollectionFirstBlock() : buildSourceBlock(data)) +
      buildComboBlock(almostCombos) +
      // Per-deck, because it is filtered to the commander's colour identity —
      // so it belongs here in the volatile tail and not in a cached block.
      buildNewCardsBlock(recent.cards, recent.sets) +
      (ownedDeck ? deckToolsBlock(ownedDeck.publicId!, ownedDeck.name) : "") +
      (sources.length ? `\n\n(You may mention these sources informed you: ${sources.join(", ")}.)` : ""),
  });

  const encoder = new TextEncoder();
  // The player pressed Stop (or left): end the model call and run no more
  // tools, so a stopped answer can't go on editing the deck unseen.
  let stopped = false;
  let current: { abort(): void } | null = null;
  const stop = () => {
    stopped = true;
    current?.abort();
  };
  req.signal.addEventListener("abort", stop);
  const stream = new ReadableStream<Uint8Array>({
    cancel: stop,
    async start(controller) {
      // The model goes silent for long stretches — while it thinks before the
      // first token, and again every time it runs a web search — long enough
      // for proxy and client idle timeouts to kill the request. Newline
      // heartbeats keep bytes flowing through those gaps.
      //
      // The beat is gated on whether a TEXT block is currently open, not on
      // what the last byte was. Inside a text block, real bytes are already
      // flowing and an injected newline would break a sentence in half.
      // Outside one — before the first block, between blocks, and through the
      // whole of a search — a newline lands on a paragraph boundary, where
      // it's invisible. Those gaps are exactly when the connection is at risk,
      // and a text block that happens to end mid-sentence used to leave them
      // completely uncovered.
      let inTextBlock = false;
      const heartbeat = setInterval(() => {
        if (inTextBlock) return;
        try {
          controller.enqueue(encoder.encode("\n"));
        } catch {
          // Stream already closed — the clear below is on its way.
        }
      //
      // TEN seconds, not fifteen. The iOS client's URLSession is configured
      // with a 20-second inactivity timeout, so a 15-second beat left five
      // seconds of margin — one slow flush, one proxy buffer, one long gap
      // between a search finishing and the next token, and the CLIENT hangs up
      // mid-answer. From the player's side that is indistinguishable from the
      // model stopping. The client is getting its own longer timeout for the
      // stream as well; this is the half that protects players who haven't
      // updated the app.
      }, 10000);
      try {
        // Opus 5.5 rejects sampling params (`temperature` → 400) and always
        // runs adaptive thinking (it can't be disabled — effort is the dial); thinking spends output tokens, so the
        // budget carries headroom beyond the visible reply. Full-decklist
        // builds (60–100 lines AFTER a heavy think) were starving at 6000 —
        // the visible reply came back truncated or empty. The stream filter
        // below passes text deltas only, so neither thinking nor the search's
        // tool blocks and citations leak into the reply.
        //
        // Web search is what keeps answers current: the model's own memory of
        // card text, bans and the metagame goes stale between sets. The
        // 20260209 tool version filters results before they hit the context
        // window on its own — declaring `code_execution` alongside it would
        // just give the model a second, confusing sandbox.
        //
        // Withheld from the collection build for the same reason that flow
        // skips research: its answer is supposed to come out of the card list
        // already in the request, so a search would only put back the dead air
        // before the first byte that the skip exists to remove.
        const tools: Anthropic.ToolUnion[] = [
          ...(buildingFromCollection ? [] : [{ type: "web_search_20260209" as const, name: "web_search" as const, max_uses: 3 }]),
          ...(ownedDeck ? ASSISTANT_TOOLS : []),
        ];
        const convo: Anthropic.MessageParam[] = messages.map((m) => ({ role: m.role, content: m.content }));
        // A server-tool turn can stop with `stop_reason: "pause_turn"` when the
        // server-side loop hits its iteration limit. Nothing errors — the
        // answer simply stops mid-thought — so resume by handing the paused
        // turn back (no extra user message: the API sees the trailing tool
        // block and picks up where it left off).
        let finalStop: Anthropic.Message["stop_reason"] = null;
        for (let attempt = 0; attempt < MAX_PASSES && !stopped; attempt++) {
          const ai = anthropic.messages.stream({
            model: "claude-opus-5-5",
            // Opus 5.5 allows 128K output. 16000 was chosen when a full decklist
            // build was starving at 6000, and it is still the ceiling a long
            // answer runs into — thinking bills against this budget too, so a
            // heavy think before a 100-line list eats it between them. This is
            // a cap and not an allocation: raising it costs nothing on the
            // answers that never approach it, and stops truncating the ones
            // that do. Not the full 128K, so a runaway still has a bound.
            max_tokens: 32000,
            output_config: { effort: EFFORT },
            system,
            tools,
            messages: convo,
          });
          current = ai;
          for await (const event of ai) {
            if (event.type === "content_block_start") {
              inTextBlock = event.content_block.type === "text";
            } else if (event.type === "content_block_stop") {
              inTextBlock = false;
            } else if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
              controller.enqueue(encoder.encode(event.delta.text));
            }
          }
          // A resume starts a fresh request: nothing is open until it says so.
          inTextBlock = false;
          const final = await ai.finalMessage();
          logUsage(final.usage, final.stop_reason);
          finalStop = final.stop_reason;
          if (final.stop_reason === "pause_turn") {
            if (attempt >= MAX_RESUMES) break;
            convo.push({ role: "assistant", content: final.content });
            continue;
          }
          if (final.stop_reason !== "tool_use" || !ownedDeck || !user || stopped) break;
          // Run the deck tools the model asked for, show the player what they
          // did, and hand the results back for the next pass.
          const results: Anthropic.ToolResultBlockParam[] = [];
          for (const use of final.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use")) {
            const out = await runAssistantTool(user, use.name, use.input);
            if (out.note) controller.enqueue(encoder.encode(`\n\n**${out.note}**\n\n`));
            if (out.changed) controller.enqueue(encoder.encode(DECKS_CHANGED));
            results.push({ type: "tool_result", tool_use_id: use.id, content: out.result, is_error: out.isError || undefined });
          }
          convo.push({ role: "assistant", content: final.content });
          convo.push({ role: "user", content: results });
        }
        // Say why, when the answer stopped for a reason other than being
        // finished. A truncated reply that explains itself is a small problem;
        // one that doesn't is indistinguishable from the app being broken.
        const note = stopNote(finalStop);
        if (note) controller.enqueue(encoder.encode(`\n\n${note}`));
        clearInterval(heartbeat);
        controller.close();
      } catch (e) {
        clearInterval(heartbeat);
        // Stopped on purpose: the abort surfaces here as an error, and there's
        // no one left to read an apology.
        if (stopped) {
          try {
            controller.close();
          } catch {
            /* already cancelled */
          }
          return;
        }
        // The detail goes to the logs; the player gets a sentence to act on.
        console.error("[chat] failed", e instanceof Error ? e.message : e);
        const busy = e instanceof Anthropic.APIError && (e.status === 429 || e.status === 529 || (e.status ?? 0) >= 500);
        controller.enqueue(
          encoder.encode(
            busy
              ? "\n\n_The assistant is busy right now. Give it a moment and ask again._"
              : "\n\n_Sorry — the assistant hit an error. Try asking again._"
          )
        );
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
      // Latency diagnostics, readable from outside the server.
      //
      // Railway's logs aren't reachable from a cloud session, so the last round
      // of tuning could only measure the total and guess at the split. These
      // three say which half a slow answer was spent in: whether the community
      // fetches ran at all, how long they took, and whether the model was even
      // handed a web_search tool — each search costs another full pass over the
      // prompt, so that flag is usually the answer.
      //
      // Headers are sent before the body, so none of this delays the stream.
      "X-Sp-Research": researched ? "ran" : "skipped",
      "X-Sp-Research-Ms": String(researchMs),
      "X-Sp-Search": buildingFromCollection ? "off" : "on",
      // New-set grounding, same reasoning. Sets at 0 means Scryfall's set list
      // didn't come back (or the cutoff needs moving); cards at 0 with sets
      // above 0 means the identity filter matched nothing, which is expected
      // for a narrow deck the week a set lands and a bug at any other time.
      "X-Sp-New-Sets": String(recent.sets.length),
      "X-Sp-New-Cards": String(recent.cards.length),
    },
  });
}
