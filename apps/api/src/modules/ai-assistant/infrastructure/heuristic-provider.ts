/**
 * Heuristic AI provider — the offline fallback.
 *
 * It implements the same LLMProvider contract but answers the assistant’s
 * structured tasks with deterministic, local extraction. This is what makes
 * the “graceful degradation” promise real: with no API key configured, the
 * assistant still returns useful summaries, action items and reply
 * suggestions, and core chat is never blocked by an AI outage.
 */
import type {
  AICompletionRequest,
  AICompletionResult,
  LLMProvider,
} from '../../../shared/application/ports.ts';

export class HeuristicProvider implements LLMProvider {
  readonly name = 'heuristic-local';
  readonly available = true;

  /** Recognizes the task marker the AI service embeds in the system prompt. */
  async complete(req: AICompletionRequest): Promise<AICompletionResult> {
    const task = /TASK:(\w+)/.exec(req.system)?.[1] ?? 'summary';
    // Only analyze the delimited transcript — never the instruction text.
    const marker = /<<<TRANSCRIPT([\s\S]*?)(?:TRANSCRIPT>>>|$)/.exec(req.user);
    const body = marker ? marker[1] : req.user;
    const lines = body
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && /^[^\s:][^:]{0,40}:/.test(l));

    let text: string;
    switch (task) {
      case 'replies':
        text = JSON.stringify(this.suggestReplies(lines));
        break;
      case 'actions':
        text = JSON.stringify(this.extractActions(lines));
        break;
      case 'summary':
      default:
        text = this.summarize(lines);
    }
    return { text, provider: this.name, model: 'rules-v1' };
  }

  private splitSpeaker(line: string): { speaker: string; text: string } {
    const idx = line.indexOf(':');
    if (idx === -1) return { speaker: 'someone', text: line };
    return { speaker: line.slice(0, idx).trim(), text: line.slice(idx + 1).trim() };
  }

  private summarize(lines: string[]): string {
    if (lines.length === 0) return 'There are no messages to summarize yet.';
    const speakers = new Map<string, number>();
    const topics = new Map<string, number>();
    const questions: string[] = [];
    const sentences: string[] = [];

    const stop = new Set(
      'the a an and or but if then than that this these those i you he she it we they me my your our their is are was were be been being have has had do does did to of in on at for with about from by as so just really very can will would could should not no yes what when where who how why'.split(' '),
    );

    for (const line of lines) {
      const { speaker, text } = this.splitSpeaker(line);
      speakers.set(speaker, (speakers.get(speaker) ?? 0) + 1);
      for (const word of text.toLowerCase().match(/[\p{L}\p{N}'-]{4,}/gu) ?? []) {
        if (!stop.has(word)) topics.set(word, (topics.get(word) ?? 0) + 1);
      }
      for (const sentence of text.split(/(?<=[.!?])\s+/)) {
        if (sentence.trim().length > 24) sentences.push(sentence.trim());
      }
      if (/\?\s*$/.test(text)) questions.push(`${speaker} asked: “${text.slice(0, 140)}”`);
    }

    const topSpeakers = [...speakers.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
      .map(([name]) => name);
    const topTopics = [...topics.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([word]) => word);

    const highlights = this.pickHighlights(sentences).slice(0, 3);
    const parts = [
      `This conversation covers ${lines.length} messages across ${speakers.size} participant${speakers.size === 1 ? '' : 's'}.`,
      topTopics.length ? `Recurring topics: ${topTopics.join(', ')}.` : '',
      topSpeakers.length ? `Most active: ${topSpeakers.join(', ')}.` : '',
      questions.length ? `${questions.length} question${questions.length === 1 ? ' was' : 's were'} raised.` : '',
      highlights.length ? `Key points:\n${highlights.map((h) => `• ${h}`).join('\n')}` : '',
      questions.length ? `Open question:\n${questions.slice(-1)[0]}` : '',
    ];
    return parts.filter(Boolean).join('\n\n');
  }

  private pickHighlights(sentences: string[]): string[] {
    // Prefer sentences carrying commitment/decision language.
    const weighted = sentences.map((s, i) => {
      let score = Math.min(s.length / 120, 1);
      if (/\b(decided|agree|deadline|ship|launch|plan|must|need|by \w+day|tomorrow|today)\b/i.test(s)) score += 1.2;
      if (/\?\s*$/.test(s)) score -= 0.3;
      if (i >= sentences.length - 6) score += 0.4; // recency bias
      return { s, score };
    });
    return weighted
      .sort((a, b) => b.score - a.score)
      .map((w) => (w.s.length > 180 ? `${w.s.slice(0, 177)}…` : w.s));
  }

  private extractActions(lines: string[]): { text: string; owner: string | null }[] {
    const patterns =
      /\b(will|need to|needs to|should|must|please|action item|todo|to-do|follow up|deadline|due|by (monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|eod)|can you|could you|let's)\b/i;
    const out: { text: string; owner: string | null }[] = [];
    for (const line of lines.slice(-40)) {
      const { speaker, text } = this.splitSpeaker(line);
      if (!patterns.test(text)) continue;
      for (const sentence of text.split(/(?<=[.!?])\s+/)) {
        if (!patterns.test(sentence)) continue;
        const cleaned = sentence.trim();
        if (cleaned.length < 12 || out.some((o) => o.text === cleaned)) continue;
        const owner = /\b(i|i'll|i will|i'm going to|i am going to|let me)\b/i.test(cleaned)
          ? speaker
          : null;
        out.push({ text: cleaned.slice(0, 200), owner });
        if (out.length >= 6) return out;
      }
    }
    return out;
  }

  private suggestReplies(lines: string[]): string[] {
    const last = lines[lines.length - 1] ?? '';
    const { text } = this.splitSpeaker(last);
    const lower = text.toLowerCase();
    const replies: string[] = [];
    if (/\?$/.test(text.trim())) {
      replies.push('Yes, that works for me.', 'Let me check and get back to you.', 'Good question — here’s my take: ');
    } else if (/\b(thanks|thank you|thx)\b/.test(lower)) {
      replies.push('Anytime!', 'Happy to help 👍', 'No problem at all.');
    } else if (/\b(meeting|call|sync|standup|schedule)\b/.test(lower)) {
      replies.push('Works for me — what time?', 'I can make that, adding it to my calendar.', 'Can we move it a bit later?');
    } else if (/\b(deadline|due|ship|launch|release)\b/.test(lower)) {
      replies.push('On track — I’ll update you by EOD.', 'Noted, I’ll prioritise this now.', 'Can we renegotiate the deadline slightly?');
    } else if (/\b(hi|hey|hello|morning|evening)\b/.test(lower)) {
      replies.push('Hey! How’s it going?', 'Hello 👋 What’s up?', 'Hi! Good to hear from you.');
    } else if (/[!]{2,}/.test(text)) {
      replies.push('That’s great news! 🎉', 'Love it — let’s do it.', 'Awesome, congrats!');
    } else {
      replies.push('Got it 👍', 'Sounds good — talk soon.', 'Thanks for the update!', 'Could you share a bit more detail?');
    }
    return replies.slice(0, 4);
  }
}
