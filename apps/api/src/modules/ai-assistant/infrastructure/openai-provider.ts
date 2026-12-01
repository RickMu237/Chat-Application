/**
 * OpenAI-compatible LLM adapter. Works with OpenAI, Groq, OpenRouter, Ollama,
 * vLLM, LM Studio, etc. — anything exposing /chat/completions.
 */
import type {
  AICompletionRequest,
  AICompletionResult,
  LLMProvider,
} from '../../../shared/application/ports.ts';
import { AIUnavailableError } from '../../../shared/domain/errors.ts';

export class OpenAICompatibleProvider implements LLMProvider {
  readonly name = 'openai-compatible';

  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly model: string,
  ) {}

  get available(): boolean {
    return this.apiKey.length > 0;
  }

  async complete(req: AICompletionRequest): Promise<AICompletionResult> {
    if (!this.available) throw new AIUnavailableError('No AI provider configured');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25_000);
    try {
      const res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          temperature: req.temperature ?? 0.3,
          max_tokens: req.maxTokens ?? 400,
          messages: [
            { role: 'system', content: req.system },
            { role: 'user', content: req.user },
          ],
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        throw new AIUnavailableError(`AI provider returned ${res.status} ${detail.slice(0, 120)}`);
      }
      const json = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
        usage?: { total_tokens?: number };
      };
      const text = json.choices?.[0]?.message?.content?.trim() ?? '';
      if (!text) throw new AIUnavailableError('AI provider returned an empty response');
      return { text, provider: this.name, model: this.model, tokensUsed: json.usage?.total_tokens };
    } catch (err) {
      if (err instanceof AIUnavailableError) throw err;
      throw new AIUnavailableError(
        err instanceof Error && err.name === 'AbortError'
          ? 'AI provider timed out'
          : 'AI provider is unreachable',
      );
    } finally {
      clearTimeout(timeout);
    }
  }
}
