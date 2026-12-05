// Shared test helpers: a fake Claude streaming endpoint.

export interface CapturedRequest {
  url: string;
  headers: Record<string, string>;
  body: any;
  signal?: AbortSignal | null;
}

function sse(events: Array<[string, unknown]>): string {
  return events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");
}

/** SSE body for a streamed text answer split into `chunks`. */
export function streamBody(chunks: string[], stopReason = "end_turn", model = "claude-opus-5-5"): string {
  const events: Array<[string, unknown]> = [
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: "msg_test",
          type: "message",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      },
    ],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ...chunks.map(
      (text) =>
        ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }] as [
          string,
          unknown,
        ],
    ),
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    [
      "message_delta",
      { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 5 } },
    ],
    ["message_stop", { type: "message_stop" }],
  ];
  return sse(events);
}

export type Responder = (req: CapturedRequest) => Response | Promise<Response>;

/** A fetch replacement that records requests and answers with `responder`. */
export function fakeFetch(responder: Responder) {
  const requests: CapturedRequest[] = [];
  const fn = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const req: CapturedRequest = {
      url: String(input),
      headers,
      body: init?.body ? JSON.parse(String(init.body)) : null,
      signal: init?.signal,
    };
    requests.push(req);
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    return responder(req);
  };
  return { fetch: fn as unknown as typeof fetch, requests };
}

export function sseResponse(body: string): Response {
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

export function errorResponse(status: number, type: string, message: string): Response {
  return new Response(JSON.stringify({ type: "error", error: { type, message } }), {
    status,
    headers: { "content-type": "application/json" },
  });
}
