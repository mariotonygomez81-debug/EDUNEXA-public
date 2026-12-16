import { createHash, randomUUID } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { NextResponse } from "next/server";
import {
  platformRpc, readJson, requirePlatformSuperadmin, rpcErrorResponse, validUuid,
} from "@/lib/auth/platform-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const PAGE_SIZE = 500;
const MAX_TOTAL_ROWS = 250_000;
const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
const ALLOWED_MODULES = ["classroom_attendance_sessions", "classroom_attendance_records"] as const;
type ExportModule = typeof ALLOWED_MODULES[number];
type Row = Record<string, unknown>;
const MODULE_COLUMNS: Record<ExportModule, string[]> = {
  classroom_attendance_sessions: ["id","institution_id","classroom_id","division_id","held_on","status","created_at","updated_at"],
  classroom_attendance_records: ["id","session_id","institution_id","student_id","status","recorded_at","updated_at"],
};
const MODULE_TITLES: Record<ExportModule, string> = {
  classroom_attendance_sessions: "Sesiones de asistencia de aulas virtuales",
  classroom_attendance_records: "Registros de asistencia de aulas virtuales",
};
const json = (body: Record<string, unknown>, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, max-age=0" } });
const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isModule = (value: unknown): value is ExportModule =>
  typeof value === "string" && (ALLOWED_MODULES as readonly string[]).includes(value);

function csv(rows: Row[], columns: string[]) {
  const quote = (value: unknown) => {
    const raw = value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
    return '"' + raw.replace(/"/g, '""') + '"';
  };
  return "\uFEFF" + [columns.map(quote).join(","), ...rows.map(row => columns.map(key => quote(row[key])).join(","))].join("\r\n");
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n=0;n<256;n++) { let c=n; for(let k=0;k<8;k++) c=(c&1)?(0xedb88320^(c>>>1)):(c>>>1); table[n]=c>>>0; }
  return table;
})();
function crc32(buffer: Buffer) {
  let crc=0xffffffff;
  for (const byte of buffer) crc=CRC_TABLE[(crc^byte)&0xff] ^ (crc>>>8);
  return (crc^0xffffffff)>>>0;
}
function zip(files: Array<{name:string;data:Buffer}>) {
  const local: Buffer[]=[]; const central: Buffer[]=[]; let offset=0;
  const now=new Date(); const dosTime=(now.getHours()<<11)|(now.getMinutes()<<5)|(Math.floor(now.getSeconds()/2));
  const dosDate=((Math.max(1980,now.getFullYear())-1980)<<9)|((now.getMonth()+1)<<5)|now.getDate();
  for(const file of files) {
    const name=Buffer.from(file.name,"utf8"), compressed=deflateRawSync(file.data), crc=crc32(file.data);
    const header=Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50,0); header.writeUInt16LE(20,4); header.writeUInt16LE(0x0800,6);
    header.writeUInt16LE(8,8); header.writeUInt16LE(dosTime,10); header.writeUInt16LE(dosDate,12);
    header.writeUInt32LE(crc,14); header.writeUInt32LE(compressed.length,18); header.writeUInt32LE(file.data.length,22);
    header.writeUInt16LE(name.length,26); header.writeUInt16LE(0,28);
    local.push(header,name,compressed);
    const dir=Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50,0); dir.writeUInt16LE(20,4); dir.writeUInt16LE(20,6);
    dir.writeUInt16LE(0x0800,8); dir.writeUInt16LE(8,10); dir.writeUInt16LE(dosTime,12); dir.writeUInt16LE(dosDate,14);
    dir.writeUInt32LE(crc,16); dir.writeUInt32LE(compressed.length,20); dir.writeUInt32LE(file.data.length,24);
    dir.writeUInt16LE(name.length,28); dir.writeUInt16LE(0,30); dir.writeUInt16LE(0,32);
    dir.writeUInt16LE(0,34); dir.writeUInt16LE(0,36); dir.writeUInt32LE(0,38); dir.writeUInt32LE(offset,42);
    central.push(dir,name);
    offset += header.length+name.length+compressed.length;
  }
  const centralBytes=Buffer.concat(central), localBytes=Buffer.concat(local), end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50,0); end.writeUInt16LE(0,4); end.writeUInt16LE(0,6);
  end.writeUInt16LE(files.length,8); end.writeUInt16LE(files.length,10);
  end.writeUInt32LE(centralBytes.length,12); end.writeUInt32LE(localBytes.length,16); end.writeUInt16LE(0,20);
  return Buffer.concat([localBytes,centralBytes,end]);
}

async function loadModule(
  supabase: Parameters<typeof platformRpc>[0],
  institutionId: string, academicYearId: string, module: ExportModule,
) {
  const rows: Row[]=[]; let cursor: string | null=null; let expectedTotal=0; let more=true;
  while(more) {
    const result=await platformRpc(supabase,"platform_export_institutional_year_page_v1",{
      p_institution_id:institutionId,p_academic_year_id:academicYearId,p_module:module,
      p_after_id:cursor,p_limit:PAGE_SIZE,
    });
    if(result.error) throw new Error("export_page_failed");
    if(!isObject(result.data)||result.data.available!==true||!Array.isArray(result.data.rows)
      ||!Number.isInteger(result.data.total_count)||typeof result.data.has_more!=="boolean"
      ||(result.data.next_cursor!==null&&typeof result.data.next_cursor!=="string")) throw new Error("export_page_invalid");
    expectedTotal=Number(result.data.total_count);
    const page=result.data.rows.filter(isObject);
    if(page.length===0&&result.data.has_more) throw new Error("export_cursor_stalled");
    rows.push(...page);
    if(rows.length>MAX_TOTAL_ROWS) throw new Error("export_limit_exceeded");
    more=result.data.has_more;
    if(more) {
      const next=result.data.next_cursor;
      if(typeof next!=="string"||next===cursor) throw new Error("export_cursor_invalid");
      cursor=next;
    }
  }
  if(rows.length!==expectedTotal) throw new Error("export_count_mismatch");
  return rows;
}

export async function GET(request: Request) {
  const auth=await requirePlatformSuperadmin(request);
  if(!auth.ok) return auth.response;
  const institutionId=new URL(request.url).searchParams.get("institutionId")??"";
  if(!validUuid(institutionId)) return json({error:"Seleccioná una institución válida."},400);
  const result=await platformRpc(auth.supabase,"platform_list_institution_export_years_v1",{p_institution_id:institutionId});
  if(result.error) return rpcErrorResponse(result.error);
  const payload=isObject(result.data)?result.data:{};
  return json({academicYears:Array.isArray(payload.academic_years)?payload.academic_years:[]});
}

export async function POST(request: Request) {
  const auth=await requirePlatformSuperadmin(request,true);
  if(!auth.ok) return auth.response;
  const body=await readJson(request);
  if(!body) return json({error:"La solicitud no es válida."},400);
  const institutionId=typeof body.institutionId==="string"?body.institutionId:"";
  const academicYearId=typeof body.academicYearId==="string"?body.academicYearId:"";
  const modules=Array.isArray(body.modules)?body.modules:[];
  const action=body.action;
  if(!validUuid(institutionId)||!validUuid(academicYearId)||modules.length<1||modules.length>2
    ||modules.some(module=>!isModule(module))||new Set(modules).size!==modules.length
    ||(action!=="preview"&&action!=="download")) {
    return json({error:"Institución, ciclo lectivo, módulos y operación son obligatorios."},400);
  }
  const selected=modules as ExportModule[];
  const preview=await platformRpc(auth.supabase,"platform_preview_institutional_year_export_v1",{
    p_institution_id:institutionId,p_academic_year_id:academicYearId,p_modules:selected,
  });
  if(preview.error) return rpcErrorResponse(preview.error);
  if(!isObject(preview.data)||!isObject(preview.data.modules)) {
    return json({error:"La vista previa devolvió un formato inesperado."},503);
  }
  const previewCounts: Record<string,number>={};
  for(const module of selected) {
    const item=preview.data.modules[module];
    if(!isObject(item)||!Number.isSafeInteger(item.count)||Number(item.count)<0||item.available!==true) {
      return json({error:"No se pudo validar el recuento de los conjuntos seleccionados."},503);
    }
    previewCounts[module]=Number(item.count);
  }
  const previewTotal=Object.values(previewCounts).reduce((sum,count)=>sum+count,0);
  const withinLimit=previewTotal<=MAX_TOTAL_ROWS;
  if(action==="preview") return json({
    preview:{...preview.data,total_records:previewTotal,within_limit:withinLimit,
      limit:MAX_TOTAL_ROWS},
  });
  if(!withinLimit) return json({error:"La exportación supera el límite total de 250.000 registros del paquete."},413);

  try {
    const counts: Record<string,number>={};
    const files: Array<{name:string;data:Buffer}>=[];
    let totalRows=0;
    for(const module of selected) {
      const rows=await loadModule(auth.supabase,institutionId,academicYearId,module);
      counts[module]=rows.length;
      totalRows+=rows.length;
      if(totalRows>MAX_TOTAL_ROWS) throw new Error("export_limit_exceeded");
      if(rows.length!==previewCounts[module]) throw new Error("export_count_mismatch");
      const csvText=csv(rows,MODULE_COLUMNS[module]);
      const csvBuffer=Buffer.from(csvText,"utf8");
      files.push({name:`${module}.csv`,data:csvBuffer});
    }
    const totalRecords=Object.values(counts).reduce((sum,count)=>sum+count,0);
    const manifest={
      format:"EDUNEXA_INSTITUTIONAL_ACADEMIC_YEAR_EXPORT",
      schema_version:"1.0.0",
      scope:"one_institution_one_academic_year",
      institution_id:institutionId,
      academic_year_id:academicYearId,
      generated_at:new Date().toISOString(),
      generated_by:"global_superadmin",
      modules:selected.map(key=>({key,title:MODULE_TITLES[key],record_count:counts[key]})),
      total_records:totalRecords,
      files:files.map(file=>({name:file.name,bytes:file.data.length,sha256:createHash("sha256").update(file.data).digest("hex")})),
      not_exported:[{key:"admin_document_files",reason:"No existe una relación verificable con el ciclo lectivo seleccionado."},{key:"other_institutional_modules",reason:"Esta versión habilita únicamente sesiones y registros de asistencia áulica; los demás conjuntos requieren validación de su relación con el ciclo y de sus proyecciones seguras."}],
      privacy:{
        excluded:["contraseñas, tokens, sesiones y secretos","notas de texto libre","identificadores de usuario Auth y datos de contacto","rutas y objetos binarios de almacenamiento"],
        included_relationship_keys:["institution_id","classroom_id","division_id","session_id","student_id"],
      },
      pagination:"keyset_by_primary_key_id",
    };
    files.push({name:"manifest.json",data:Buffer.from(JSON.stringify(manifest,null,2),"utf8")});
    const archive=zip(files);
    if(archive.length>MAX_ARCHIVE_BYTES) return json({error:"El ZIP supera el límite de seguridad de 50 MB."},413);
    const checksum=createHash("sha256").update(archive).digest("hex");
    const audit=await platformRpc(auth.supabase,"platform_register_institutional_year_export_v1",{
      p_institution_id:institutionId,p_academic_year_id:academicYearId,p_modules:selected,
      p_counts:counts,p_checksum_sha256:checksum,p_archive_bytes:archive.length,p_request_id:randomUUID(),
    });
    if(audit.error) return rpcErrorResponse(audit.error);
    return new Response(new Uint8Array(archive),{status:200,headers:{
      "Content-Type":"application/zip",
      "Content-Disposition":`attachment; filename="EDUNEXA-export-${institutionId.slice(0,8)}-${academicYearId.slice(0,8)}.zip"`,
      "Cache-Control":"no-store, max-age=0",
      "X-EDUNEXA-SHA256":checksum,
      "X-EDUNEXA-Audit-Event":String((isObject(audit.data)?audit.data.audit_event_id:"")??""),
    }});
  } catch(error) {
    const code=error instanceof Error?error.message:"";
    const message=code==="export_limit_exceeded"?"La exportación supera el límite de 250.000 registros."
      :code==="export_count_mismatch"?"Los registros cambiaron durante la exportación. Volvé a generar la vista previa."
      :"No se pudo completar la exportación segura. No se entregó un archivo parcial.";
    return json({error:message},code==="export_limit_exceeded"?413:503);
  }
}
