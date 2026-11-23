// Servidor MCP de SOLO LECTURA sobre la API web ZEXPENSE2.
// Herramientas:
//   - buscar_informes_gastos -> GET ExpenseReport (cabecera)
//   - ver_posiciones_informe -> GET ExpenseItem   (posiciones de un informe)
//   - listar_ficheros_informe -> GET ExpenseAttachment (metadatos de los adjuntos)
//   - descargar_fichero      -> GET ExpenseAttachment(...)/AttachmentContent (binario; solo guarda en disco si guardar=true)
//
// Importante: en un servidor MCP por stdio, la salida estándar (stdout) es
// el canal del protocolo. Los mensajes de log van siempre por console.error.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";
import { getAccessToken, invalidateAccessToken } from "./auth.js";

const REPORT_ID_LENGTH = 10; // report_id : abap.char(10); el número real ocupa 8 posiciones

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

// ---------- textos de los códigos (para que la IA y el usuario los entiendan) ----------
const HEADER_STATUS_TEXT = {
  OPEN: "Abierta",
  SENT: "Enviada",
  APPROVED: "Aprobada",
  REJECTED: "Rechazada",
};
const EXPENSE_TYPE_TEXT = { // ZVH_EXPENSE_TYPE
  HOTEL: "Hotel",
  TAXI: "Taxi / Uber",
  MEAL: "Comida",
  KM: "Kilometraje",
};
const ITEM_STATUS_TEXT = { // ZVH_ITEM_STATUS
  VALID: "Válido",
  PENDING: "Pendiente factura",
  OBSERVED: "Observado",
};

// ---------- helpers OData ----------
const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;
const stripZeros = (value) => {
  const v = String(value).trim();
  return /^\d+$/.test(v) ? String(Number(v)) : v;
};
// "7" o "0000000007" -> "7"
const toReportId = stripZeros;
// "000121" -> "121" (el CustomerID viene sin ceros a la izquierda)
const toCustomerId = stripZeros;

// El ReportId está guardado con relleno ("       7" / "00000007", 8 posiciones).
// Para no depender del relleno exacto, se filtra por todas las variantes (OR)
// con espacios y con ceros, y luego se compara exacto en el programa.
function reportIdFilter(rawId) {
  const id = toReportId(rawId);
  const variants = new Set([id]);
  if (/^\d+$/.test(id)) {
    for (let len = id.length + 1; len <= REPORT_ID_LENGTH; len++) {
      variants.add(id.padStart(len, " "));
      variants.add(id.padStart(len, "0"));
    }
  }
  return `(${[...variants].map((v) => `ReportId eq ${quote(v)}`).join(" or ")})`;
}

function buildUrl(entity, { select, filters, orderby, top }) {
  const params = new URLSearchParams();
  params.set("$select", select);
  if (filters.length) params.set("$filter", filters.join(" and "));
  params.set("$orderby", orderby);
  params.set("$top", String(top));
  if (config.sapClient) params.set("sap-client", config.sapClient);
  return `${config.serviceUrl}${entity}?${params.toString().replace(/\+/g, "%20")}`;
}

async function odataRequest(url, accept) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const token = await getAccessToken();
    const res = await fetch(url, {
      method: "GET", // único verbo que usa este servidor
      headers: { Authorization: `Bearer ${token}`, Accept: accept },
      redirect: "manual",
    });
    if (res.status === 401 && attempt === 1) {
      invalidateAccessToken();
      continue;
    }
    if (res.status >= 300 && res.status < 400) {
      throw new Error(`El servicio redirigió (${res.status}), seguramente a una página de login. Revisá el host de SERVICE_URL.`);
    }
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Error OData (${res.status}): ${text.slice(0, 500)}`);
    }
    return res;
  }
}

async function odataGet(url) {
  return (await odataRequest(url, "application/json")).json();
}

// Contenido binario (stream de un adjunto)
async function odataGetBinary(url) {
  const res = await odataRequest(url, "*/*");
  return {
    buffer: Buffer.from(await res.arrayBuffer()),
    contentType: res.headers.get("content-type") ?? "",
  };
}

// ---------- adjuntos ----------
const ATTACH_ENTITY = "ExpenseAttachment"; // nombre del entity set de ZC_EXPAPI_ATTACH en el servicio
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;   // imágenes más grandes: solo se guardan en disco
const MAX_FILE_BYTES = 20 * 1024 * 1024;   // límite de descarga
const sizeText = (b) =>
  b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`;
const PDF_SCALE = 1.5;                     // resolución de la vista previa del PDF

// Primera página de un PDF como PNG (vista previa para el chat).
// pdf-to-img se carga solo cuando hace falta: si no está instalado, se devuelve null
// y el servidor sigue funcionando (el PDF queda guardado en disco igual).
async function pdfFirstPageToPng(buffer) {
  try {
    const { pdf } = await import("pdf-to-img");
    const doc = await pdf(buffer, { scale: PDF_SCALE });
    return { png: await doc.getPage(1), pages: doc.length };
  } catch (e) {
    console.error(`[pdf-preview] ${e.message}`);
    return null;
  }
}

// El nombre viene de los datos: se quita cualquier ruta y los caracteres no válidos en Windows
const safeFileName = (n) =>
  path.basename(String(n || "fichero")).replace(/[<>:"/\\|?*\x00-\x1F]/g, "_").trim() || "fichero";

// Adjuntos de un informe (y opcionalmente de una posición), con las claves tal como vienen de SAP
async function readAttachments(rawReportId, rawItemId) {
  const data = await odataGet(buildUrl(ATTACH_ENTITY, {
    select: "ReportId,ItemId,AttachId,FileName,MimeType,Description,LastChangedAt",
    filters: [reportIdFilter(rawReportId)],
    orderby: "ItemId asc,AttachId asc",
    top: 200,
  }));
  const wantedId = toReportId(rawReportId);
  const wantedItem = rawItemId ? stripZeros(rawItemId) : null;
  return (data.value ?? []).filter((a) =>
    stripZeros(a.ReportId ?? "") === wantedId &&
    (!wantedItem || stripZeros(a.ItemId ?? "") === wantedItem)
  );
}

// URL del contenido con las claves exactas (relleno incluido) devueltas por SAP
function attachmentContentUrl(a) {
  const key = (v) => (typeof v === "number" ? String(v) : encodeURIComponent(quote(v)));
  const keys = `ReportId=${key(a.ReportId)},ItemId=${key(a.ItemId)},AttachId=${key(a.AttachId)}`;
  const client = config.sapClient ? `?sap-client=${encodeURIComponent(config.sapClient)}` : "";
  return `${config.serviceUrl}${ATTACH_ENTITY}(${keys})/AttachmentContent${client}`;
}

const ok = (text) => ({ content: [{ type: "text", text }] });
const fail = (tool, e) => {
  console.error(`[${tool}] ${e.message}`);
  return { isError: true, content: [{ type: "text", text: e.message }] };
};

// ---------- servidor MCP ----------
const server = new McpServer({ name: "zexpense2", version: "0.5.0" });

// ===== Herramienta 1: cabeceras =====
server.registerTool(
  "buscar_informes_gastos",
  {
    title: "Buscar informes de gastos",
    description:
      "Busca cabeceras de informes de gastos en SAP (app ZEXPENSE2). " +
      "Usala cuando el usuario pregunte por sus informes de gastos, estados, importes o fechas. " +
      "Estados: OPEN = abierta (todavía no enviada), SENT = enviada (pendiente de aprobación), " +
      "APPROVED = aprobada, REJECTED = rechazada (ver RejectReason). " +
      "Sin filtros devuelve los más recientes. Para ver el detalle (posiciones) de un informe usá ver_posiciones_informe. " +
      "Solo lee datos, no modifica nada.",
    inputSchema: {
      id_informe: z.string().max(REPORT_ID_LENGTH).optional()
        .describe("ID del informe, por ejemplo '7'"),
      cliente: z.string().max(10).optional()
        .describe("ID del cliente, por ejemplo '121'"),
      estado: z.enum(["OPEN", "SENT", "APPROVED", "REJECTED"]).optional()
        .describe("Estado del informe"),
      fecha_desde: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
        .describe("Fecha del informe desde (AAAA-MM-DD)"),
      fecha_hasta: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
        .describe("Fecha del informe hasta (AAAA-MM-DD)"),
      max_resultados: z.number().int().min(1).max(50).optional()
        .describe("Cantidad máxima de informes (por defecto 20, máximo 50)"),
    },
    annotations: READ_ONLY,
  },
  async (args) => {
    try {
      const filters = [];
      if (args.id_informe) filters.push(reportIdFilter(args.id_informe));
      if (args.cliente) filters.push(`CustomerID eq ${quote(toCustomerId(args.cliente))}`);
      if (args.estado) filters.push(`HeaderStatus eq ${quote(args.estado)}`);
      if (args.fecha_desde) filters.push(`ReportDate ge ${args.fecha_desde}`);
      if (args.fecha_hasta) filters.push(`ReportDate le ${args.fecha_hasta}`);

      const data = await odataGet(buildUrl("ExpenseReport", {
        select: "ReportId,CustomerID,ReportDate,Reason,HeaderStatus,TotalAmount,CurrencyCode,RejectReason",
        filters,
        orderby: "ReportDate desc",
        top: args.max_resultados ?? 20,
      }));

      const wantedId = args.id_informe ? toReportId(args.id_informe) : null;
      const informes = (data.value ?? [])
        .map((r) => ({
          ...r,
          ReportId: String(r.ReportId ?? "").trim(),
          HeaderStatusText: HEADER_STATUS_TEXT[r.HeaderStatus] ?? r.HeaderStatus,
        }))
        .filter((r) => !wantedId || r.ReportId === wantedId); // "7" no debe traer "17"

      const summary = informes.length
        ? `${informes.length} informe(s) encontrado(s).`
        : "No se encontraron informes con esos filtros.";
      return ok(`${summary}\n${JSON.stringify(informes, null, 2)}`);
    } catch (e) {
      return fail("buscar_informes_gastos", e);
    }
  }
);

// ===== Herramienta 2: posiciones de un informe =====
server.registerTool(
  "ver_posiciones_informe",
  {
    title: "Ver posiciones de un informe de gastos",
    description:
      "Devuelve las posiciones (líneas de gasto) de UN informe de gastos de SAP (app ZEXPENSE2), " +
      "con el número de posiciones y la suma de importes por moneda. " +
      "Usala cuando el usuario pida el detalle, las líneas o las posiciones de un informe. " +
      "Tipos de gasto (ExpenseType): HOTEL = hotel, TAXI = taxi/Uber, MEAL = comida, KM = kilometraje. " +
      "Estados de posición (ItemStatus): VALID = válido, PENDING = pendiente de factura, OBSERVED = observado. " +
      "Solo lee datos, no modifica nada.",
    inputSchema: {
      id_informe: z.string().min(1).max(REPORT_ID_LENGTH)
        .describe("ID del informe, por ejemplo '7'"),
    },
    annotations: READ_ONLY,
  },
  async (args) => {
    try {
      const data = await odataGet(buildUrl("ExpenseItem", {
        select: "ReportId,ItemId,ExpenseType,ItemStatus,Vendor,ExpenseDate,Amount,CurrencyCode",
        filters: [reportIdFilter(args.id_informe)],
        orderby: "ItemId asc",
        top: 100,
      }));

      const wantedId = toReportId(args.id_informe);
      const posiciones = (data.value ?? [])
        .filter((p) => String(p.ReportId ?? "").trim() === wantedId)
        .map(({ ReportId, ...p }) => ({
          ...p,
          ItemId: String(p.ItemId ?? "").trim(),
          ExpenseTypeText: EXPENSE_TYPE_TEXT[p.ExpenseType] ?? p.ExpenseType,
          ItemStatusText: ITEM_STATUS_TEXT[p.ItemStatus] ?? p.ItemStatus,
        }));

      if (!posiciones.length) {
        return ok(`El informe ${wantedId} no tiene posiciones (o no existe).`);
      }

      // Suma por moneda (por si hubiera posiciones en monedas distintas)
      const totales = {};
      for (const p of posiciones) {
        totales[p.CurrencyCode] = Math.round(((totales[p.CurrencyCode] ?? 0) + Number(p.Amount ?? 0)) * 100) / 100;
      }
      const totalTxt = Object.entries(totales).map(([cur, sum]) => `${sum} ${cur}`).join(" + ");

      return ok(
        `Informe ${wantedId}: ${posiciones.length} posición(es). Total: ${totalTxt}.\n` +
        JSON.stringify(posiciones, null, 2)
      );
    } catch (e) {
      return fail("ver_posiciones_informe", e);
    }
  }
);

// ===== Herramienta 3: lista de ficheros (adjuntos) de un informe =====
server.registerTool(
  "listar_ficheros_informe",
  {
    title: "Listar ficheros de un informe de gastos",
    description:
      "Lista los ficheros adjuntos (justificantes) de las posiciones de UN informe de gastos de SAP (app ZEXPENSE2): " +
      "posición, id de adjunto, nombre, tipo MIME y descripción. No descarga el contenido. " +
      "Usala cuando el usuario pida los ficheros, adjuntos o justificantes de un informe o de una posición; " +
      "después usá descargar_fichero para cada fichero que haya que mostrar. " +
      "Solo lee datos, no modifica nada.",
    inputSchema: {
      id_informe: z.string().min(1).max(REPORT_ID_LENGTH)
        .describe("ID del informe, por ejemplo '8'"),
      id_posicion: z.string().max(10).optional()
        .describe("Opcional: solo los adjuntos de esta posición, por ejemplo '1'"),
    },
    annotations: READ_ONLY,
  },
  async (args) => {
    try {
      const adjuntos = (await readAttachments(args.id_informe, args.id_posicion))
        .map(({ ReportId, ...a }) => ({
          ...a,
          ItemId: stripZeros(a.ItemId ?? ""),
          AttachId: stripZeros(a.AttachId ?? ""),
        }));

      const wantedId = toReportId(args.id_informe);
      const ambito = args.id_posicion ? ` (posición ${stripZeros(args.id_posicion)})` : "";
      if (!adjuntos.length) {
        return ok(`El informe ${wantedId}${ambito} no tiene ficheros adjuntos (o no existe).`);
      }
      return ok(
        `Informe ${wantedId}${ambito}: ${adjuntos.length} fichero(s).\n` +
        JSON.stringify(adjuntos, null, 2)
      );
    } catch (e) {
      return fail("listar_ficheros_informe", e);
    }
  }
);

// ===== Herramienta 4: ver (y opcionalmente guardar) un fichero =====
// Por defecto NO escribe nada en el PC: solo devuelve el contenido para verlo en el chat.
// Solo guarda una copia en la carpeta de justificantes si guardar = true.
server.registerTool(
  "descargar_fichero",
  {
    title: "Ver o guardar un fichero de una posición",
    description:
      "Trae UN fichero adjunto de una posición de un informe de gastos de SAP (app ZEXPENSE2) para mostrarlo: " +
      "si es una imagen (jpg, png...) la devuelve, y si es un PDF devuelve su primera página como imagen, " +
      "para verlo y poder comparar importe, fecha y proveedor con la posición. " +
      "Por defecto NO guarda nada en el PC. Usá guardar = true SOLO cuando el usuario pida explícitamente " +
      "descargar, guardar o bajar el fichero a su PC; para 'mostrar' o 'ver' dejalo en false. " +
      "Los ids salen de listar_ficheros_informe. Solo lee datos de SAP, no modifica nada.",
    inputSchema: {
      id_informe: z.string().min(1).max(REPORT_ID_LENGTH)
        .describe("ID del informe, por ejemplo '8'"),
      id_posicion: z.string().min(1).max(10)
        .describe("ID de la posición, por ejemplo '1'"),
      id_adjunto: z.string().min(1).max(10)
        .describe("ID del adjunto, por ejemplo '1'"),
      guardar: z.boolean().optional()
        .describe("true solo si el usuario pide guardar/descargar el fichero en su PC. Por defecto false (solo mostrar)"),
    },
    annotations: READ_ONLY,
  },
  async (args) => {
    try {
      // Se buscan las claves reales (con su relleno) en vez de construirlas a mano
      const wantedAttach = stripZeros(args.id_adjunto);
      const adj = (await readAttachments(args.id_informe, args.id_posicion))
        .find((a) => stripZeros(a.AttachId ?? "") === wantedAttach);
      if (!adj) {
        return ok(`No existe el adjunto ${wantedAttach} en la posición ${stripZeros(args.id_posicion)} del informe ${toReportId(args.id_informe)}.`);
      }

      const reportId = stripZeros(adj.ReportId);
      const itemId = stripZeros(adj.ItemId);
      const attachId = stripZeros(adj.AttachId);
      const nombre = adj.FileName ? `"${adj.FileName}" (posición ${itemId}, adjunto ${attachId})` : `${attachId} de la posición ${itemId}`;

      const { buffer, contentType } = await odataGetBinary(attachmentContentUrl(adj));
      if (!buffer.length) return ok(`El adjunto ${nombre} del informe ${reportId} está vacío (no tiene fichero subido).`);
      if (buffer.length > MAX_FILE_BYTES) {
        return ok(`El adjunto ${nombre} ocupa ${sizeText(buffer.length)}; el límite es ${sizeText(MAX_FILE_BYTES)}.`);
      }

      const mime = (adj.MimeType || contentType || "application/octet-stream").split(";")[0].trim().toLowerCase();

      let file = null;
      if (args.guardar === true) {
        const folder = path.join(config.filesDir, `Informe_${reportId}`);
        await fs.mkdir(folder, { recursive: true });
        file = path.join(folder, `Pos${itemId}_Adj${attachId}_${safeFileName(adj.FileName)}`);
        await fs.writeFile(file, buffer);
      }

      const resumen = {
        ItemId: itemId,
        AttachId: attachId,
        FileName: adj.FileName,
        MimeType: mime,
        Description: adj.Description,
        Tamano: sizeText(buffer.length),
        GuardadoEn: file ?? "No guardado en el PC (solo mostrar)",
      };
      const content = [{ type: "text", text: `${file ? "Fichero guardado" : "Fichero leído"}.\n${JSON.stringify(resumen, null, 2)}` }];
      const verCompleto = file ? "abrilo desde la ruta" : "pedí guardarlo para verlo completo";

      if (mime.startsWith("image/") && buffer.length <= MAX_IMAGE_BYTES) {
        content.push({ type: "image", data: buffer.toString("base64"), mimeType: mime });
      } else if (mime.startsWith("image/")) {
        content[0].text += `\nImagen demasiado grande para mostrarla (${sizeText(buffer.length)}); ${verCompleto}.`;
      } else if (mime === "application/pdf") {
        const preview = await pdfFirstPageToPng(buffer);
        if (preview && preview.png.length <= MAX_IMAGE_BYTES) {
          content[0].text += `\nPDF de ${preview.pages} página(s): se adjunta la página 1 como imagen.` +
            (preview.pages > 1 ? ` Para ver el resto, ${verCompleto}.` : "");
          content.push({ type: "image", data: preview.png.toString("base64"), mimeType: "image/png" });
        } else {
          content[0].text += `\nNo se pudo generar la vista previa del PDF; ${verCompleto}.`;
        }
      } else {
        content[0].text += `\nTipo ${mime}: no se puede mostrar en el chat; ${verCompleto}.`;
      }
      return { content };
    } catch (e) {
      return fail("descargar_fichero", e);
    }
  }
);

await server.connect(new StdioServerTransport());
console.error("[zexpense2-mcp] Servidor MCP listo (solo lectura, 4 herramientas).");
