import { who } from "../server/paths.ts";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { startSse } from "./sse.ts";

const STEPS = ["nuevo", "material", "must", "listen", "music", "guion", "board", "style", "draft", "final", "repaso"] as const;
const step = z.enum(STEPS);

const TOOLS = {
  status: {
    description: "Muestra a " + who() + " en la app qué estás haciendo (progreso de algo largo).",
    schema: z.object({ text: z.string(), busy: z.boolean().optional() }),
  },
  ask: {
    description:
      "Plantea a " + who() + " una decisión con opciones. Devuelve ask_id=<id>; su respuesta llega como kind=\"answer\". Una pregunta abierta por paso: una nueva para el mismo step sustituye a la anterior (el resultado dice cuáles ha retirado).",
    schema: z
      .object({
        step,
        question: z.string(),
        options: z.array(z.object({ label: z.string(), detail: z.string().optional(), image: z.string().optional() })),
        recommended: z.number().int().min(0).optional().describe("Índice (desde 0) de la opción recomendada."),
        why: z.string().optional(),
        evidence: z.array(z.string()).optional(),
      })
      .refine((a) => a.recommended === undefined || a.recommended < a.options.length, {
        message: "recommended debe ser el índice de una de las opciones",
        path: ["recommended"],
      }),
  },
  ready: {
    description: "Avisa a " + who() + " de que algo está listo para ver en la app.",
    schema: z.object({ step, what: z.string(), path: z.string().optional() }),
  },
  reply: {
    description: "Responde a un comentario de " + who() + ".",
    schema: z.object({ text: z.string(), to: z.string().optional() }),
  },
  done: {
    description: "Marca un paso del montaje como terminado.",
    schema: z.object({ step }),
  },
} as const;

type ToolName = keyof typeof TOOLS;

const instructions = (slug: string) =>
  `Estás conectado a OboMontajes, la app de montajes de ${who()}, que tiene abierto el montaje «${slug}». ${who()} te lee en la app, no en este terminal: lo que quieras que vea va por las herramientas. Sus mensajes llegan como <channel source="montajes" kind="…">. Sigue la skill obomontajes y lee antes su references/app.md: cada parada ⏸ ${who()} se hace con ask (una decisión con opciones) o ready (algo listo para ver), el progreso largo con status y las respuestas a sus comentarios con reply. Una respuesta kind="answer" lleva el ask_id de tu pregunta. Con kind="stop", deja lo que estés haciendo y espera. Si ${who()} acaba de pedir un montaje nuevo y el proyecto «${slug}» aún no existe, créalo tú con ese slug (kind="start", paso nuevo); la despensa se propone con \`tm pantry\` y se avisa con ready en el paso material. Con la app conectada, la transcripción la lanza ${who()} desde la app: no ejecutes \`tm story --listen\`.`;

const permissionRequest = z.object({
  method: z.literal("notifications/claude/channel/permission_request"),
  params: z.object({
    request_id: z.string(),
    tool_name: z.string(),
    description: z.string(),
    input_preview: z.string(),
  }),
});

const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

export function createBridge(opts: { url: string; token: string; slug: string }): Server {
  const { url, token, slug } = opts;
  const headers = { "x-tm-token": token };
  const post = (path: string, body: unknown) =>
    fetch(`${url}${path}`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  const mcp = new Server(
    { name: "montajes", version: "0.1.0" },
    {
      capabilities: { tools: {}, experimental: { "claude/channel": {}, "claude/channel/permission": {} } },
      instructions: instructions(slug),
    },
  );

  mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: Object.entries(TOOLS).map(([name, t]) => ({
      name,
      description: t.description,
      inputSchema: z.toJSONSchema(t.schema) as { type: "object" },
    })),
  }));

  mcp.setRequestHandler(CallToolRequestSchema, async (req) => {
    if (!Object.hasOwn(TOOLS, req.params.name)) return fail(`Herramienta desconocida: ${req.params.name}`);
    const name = req.params.name as ToolName;
    const tool = TOOLS[name];
    const parsed = tool.schema.safeParse(req.params.arguments ?? {});
    if (!parsed.success) return fail(`Argumentos no válidos para ${name}: ${z.prettifyError(parsed.error)}`);
    try {
      const res = await post("/bridge/tool", { slug, name, args: parsed.data });
      if (!res.ok) return fail(`La app respondió ${res.status} a ${name}.`);
      const { text } = (await res.json()) as { text: string };
      return { content: [{ type: "text" as const, text }] };
    } catch {
      return fail("OboMontajes no está accesible ahora mismo.");
    }
  });

  mcp.setNotificationHandler(permissionRequest, async (n) => {
    try {
      await post("/bridge/permission-request", { slug, ...n.params });
    } catch {
      // app unreachable: the permission stays pending in the terminal
    }
  });

  let stop: (() => void) | undefined;
  mcp.oninitialized = () => {
    stop = startSse({
      url: `${url}/bridge/stream?slug=${encodeURIComponent(slug)}`,
      headers,
      onEvent: ({ event, data }) => {
        let payload: any;
        try {
          payload = JSON.parse(data);
        } catch {
          return;
        }
        if (typeof payload !== "object" || payload === null) return;
        if (event === "channel") {
          void mcp
            .notification({
              method: "notifications/claude/channel",
              params: { content: payload.content, meta: payload.meta ?? {} },
            })
            .catch(() => {});
        } else if (event === "permission") {
          void mcp
            .notification({
              method: "notifications/claude/channel/permission",
              params: { request_id: payload.request_id, behavior: payload.behavior },
            })
            .catch(() => {});
        }
      },
    });
  };
  const prevClose = mcp.onclose;
  mcp.onclose = () => {
    stop?.();
    prevClose?.();
  };
  return mcp;
}
