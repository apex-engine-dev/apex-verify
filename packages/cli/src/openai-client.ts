import type { ModelClient, ModelEvent, ModelRequest } from "apex-verify-engine";

export interface OpenAiClientOptions {
  /** Base URL of an OpenAI-compatible API, e.g. https://api.openai.com/v1. */
  baseUrl: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}

/** A ModelClient over any OpenAI-compatible chat-completions endpoint (OpenAI, Gemini, ...). */
/** A model call never waits forever: the caller's signal, and a time limit (APEX_MODEL_TIMEOUT_SEC, default 300 s) for the whole call. */
export function modelSignal(own?: AbortSignal): AbortSignal {
  const sec = Number(process.env.APEX_MODEL_TIMEOUT_SEC ?? 300);
  const t = AbortSignal.timeout((Number.isFinite(sec) && sec > 0 ? sec : 300) * 1000);
  if (!own) return t;
  if (typeof (AbortSignal as any).any === "function") return AbortSignal.any([own, t]);
  // Node 20.0 to 20.2 have no AbortSignal.any: join the two by hand.
  const ac = new AbortController();
  const stop = () => ac.abort();
  if (own.aborted || t.aborted) ac.abort(); else { own.addEventListener("abort", stop, { once: true }); t.addEventListener("abort", stop, { once: true }); }
  return ac.signal;
}

export function openAiClient(o: OpenAiClientOptions): ModelClient {
  const doFetch = o.fetchImpl ?? fetch;
  return {
    async *stream(req: ModelRequest): AsyncIterable<ModelEvent> {
      const body: Record<string, unknown> = {
        model: req.model,
        stream: true,
        stream_options: { include_usage: true },
        messages: req.messages.map((m) => ({ role: m.role === "tool" ? "user" : m.role, content: m.content })),
      };
      if (req.temperature !== undefined) body.temperature = req.temperature;
      if (req.maxTokens) body.max_tokens = req.maxTokens;
      if (req.stop?.length) body.stop = req.stop.slice(0, 4);
      let res: Response;
      try {
        res = await doFetch(`${o.baseUrl.replace(/\/$/, "")}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", ...(o.apiKey ? { authorization: `Bearer ${o.apiKey}` } : {}) },
          body: JSON.stringify(body),
          signal: modelSignal(req.signal),
        });
      } catch (e) {
        yield { type: "error", message: e instanceof Error ? e.message : String(e) };
        return;
      }
      if (!res.ok || !res.body) {
        yield { type: "error", message: `HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}` };
        return;
      }
      const dec = new TextDecoder();
      let buf = "";
      let full = "";
      let truncated = false, events = 0, raw = "";
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        const text = dec.decode(chunk, { stream: true });
        if (raw.length < 300) raw += text;
        buf += text;
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "[DONE]") continue;
          let j: any;
          try { j = JSON.parse(data); } catch { continue; }
          events++;
          if (j.error) { yield { type: "error", message: `the model API answered with an error: ${String(j.error.message ?? JSON.stringify(j.error)).slice(0, 300)}` }; return; }
          const delta = j.choices?.[0]?.delta?.content;
          if (typeof delta === "string" && delta) { full += delta; yield { type: "text-delta", text: delta }; }
          if (j.choices?.[0]?.finish_reason === "length") truncated = true;
          if (j.usage) yield { type: "usage", inputTokens: j.usage.prompt_tokens, outputTokens: j.usage.completion_tokens };
        }
      }
      // A 200 that is not a chat-completions stream (a retired endpoint that answers "OK", a proxy's page) is an error, not an empty answer.
      if (!events) { yield { type: "error", message: `the endpoint did not answer like an OpenAI-compatible chat API (it sent ${JSON.stringify(raw.trim().slice(0, 80))}); check --base-url and the model` }; return; }
      if (truncated) yield { type: "truncated" };
      yield { type: "message-complete", message: { content: full } };
      yield { type: "done" };
    },
  };
}
