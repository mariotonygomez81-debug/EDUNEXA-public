import { test, expect } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { readFile } from "node:fs/promises";

const required = [
  "E2E_INSTITUTION_SLUG",
  "E2E_CLASSROOM_ID",
  "E2E_ASSIGNMENT_TITLE",
  "E2E_STUDENT_EMAIL",
  "E2E_STUDENT_PASSWORD",
  "E2E_TEACHER_EMAIL",
  "E2E_TEACHER_PASSWORD",
  "E2E_STUDENT_ID",
  "E2E_GRADING_PERIOD_ID",
  "E2E_ASSESSMENT_ID",
  "E2E_INSTITUTION_ADMIN_EMAIL",
  "E2E_SYNTHETIC_PASSWORD",
];
for (const key of required) {
  if (!process.env[key]) throw new Error(`Missing required E2E environment variable: ${key}`);
}

const slug = process.env.E2E_INSTITUTION_SLUG;
const classroomId = process.env.E2E_CLASSROOM_ID;
const assignmentTitle = process.env.E2E_ASSIGNMENT_TITLE;
const classroomUrl = `/dashboard/${encodeURIComponent(slug)}/classroom/${classroomId}?section=work`;

async function signIn(page, email, password) {
  await page.goto("/login");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: /Ingresar/ }).click();
  await expect(page).toHaveURL(/\/dashboard(?:$|\/)/, { timeout: 30_000 });
  await page.goto(classroomUrl);
  await expect(page.getByRole("heading", { name: assignmentTitle, exact: true })).toBeVisible();
}

function assignmentCard(page) {
  return page.locator("article").filter({
    has: page.getByRole("heading", { name: assignmentTitle, exact: true }),
  }).first();
}

test("student private draft, cross-tab conflict, PDF submission, teacher download and grading", async ({ browser }) => {
  const studentContext = await browser.newContext();
  const studentPage = await studentContext.newPage();
  await signIn(studentPage, process.env.E2E_STUDENT_EMAIL, process.env.E2E_STUDENT_PASSWORD);
  if (process.env.E2E_SKIP_NOTIFICATION_ASSERTIONS !== "true") {
    await studentPage.goto(`/dashboard/${encodeURIComponent(slug)}/student`);
    const notificationBell = studentPage.getByRole("link", { name: /Notificaciones:/ });
    await expect(notificationBell).toBeVisible();
    await notificationBell.click();
    await expect(studentPage.getByRole("heading", { name: "Notificaciones" })).toBeVisible();
    await expect(studentPage.getByText("Tareas próximas a vencer")).toBeVisible();
    const duePreference = studentPage.locator("form").filter({
      has: studentPage.locator('input[name="notification_type"][value="assignment_due"]'),
    });
    await expect(duePreference.getByRole("checkbox")).toBeChecked();
    await studentPage.goto(classroomUrl);
  }
  await studentPage.goto(classroomUrl);

  const studentCard = assignmentCard(studentPage);
  const editor = studentCard.getByRole("textbox", { name: "Contenido de la tarea" });
  await expect(editor).toBeVisible();

  const templates = [
    ["practical", "Trabajo práctico"], ["report", "Informe"],
    ["monograph", "Monografía"], ["project", "Proyecto"],
  ];
  for (let index = 0; index < templates.length; index += 1) {
    if (index > 0) studentPage.once("dialog", (dialog) => dialog.accept());
    await studentCard.getByLabel("Plantillas de documento").selectOption(templates[index][0]);
    await expect(editor).toContainText(templates[index][1]);
  }
  await editor.fill("BORRADOR PRIVADO EDUNEXA - primera versión. Desarrollo y conclusión. " + "Contenido de prueba para validar saltos y numeración de páginas. ".repeat(220));
  await studentCard.getByLabel("Encabezado PDF").fill("EDUNEXA · E2E · Encabezado");
  await studentCard.getByLabel("Pie de página").fill("Documento de prueba · Pie");
  const tinyPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=", "base64");
  await studentCard.locator('input[type="file"][accept="image/png,image/jpeg"]').setInputFiles({
    name: "e2e-pixel.png", mimeType: "image/png", buffer: tinyPng,
  });
  await expect(editor.locator("img")).toHaveCount(1);
  await expect(studentCard.getByText(/Borrador privado sincronizado/)).toContainText("versión 1", { timeout: 30_000 });

  // A second tab starts from the same server revision, then deliberately saves stale content.
  const secondTab = await studentContext.newPage();
  await secondTab.goto(classroomUrl);
  const secondCard = assignmentCard(secondTab);
  const secondEditor = secondCard.getByRole("textbox", { name: "Contenido de la tarea" });
  await expect(secondEditor).toContainText("BORRADOR PRIVADO EDUNEXA", { timeout: 30_000 });
  // Mutate the contenteditable DOM and dispatch the same input event as a user edit.
  // Keyboard caret shortcuts are unreliable in Chromium contenteditables and can reverse
  // inserted text; this keeps the concurrency test focused on draft revision handling.
  const appendDraftParagraph = async (locator, value) => locator.evaluate((element, text) => {
    const paragraph = document.createElement("p");
    paragraph.textContent = text;
    element.appendChild(paragraph);
    element.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      inputType: "insertText",
      data: text,
    }));
  }, value);
  await appendDraftParagraph(editor, "Versión de primera pestaña.");
  await expect(studentCard.getByText(/Borrador privado sincronizado/)).toContainText("versión 2", { timeout: 30_000 });
  await appendDraftParagraph(secondEditor, "Versión elegida desde segunda pestaña.");
  await expect(secondCard.getByRole("alert")).toContainText("Detectamos cambios guardados desde otra pestaña o dispositivo.", { timeout: 30_000 });
  await secondCard.getByRole("button", { name: "Conservar mi versión" }).click();
  await expect(secondCard.getByText(/Borrador privado sincronizado/)).toContainText("versión 3", { timeout: 30_000 });
  await secondTab.close();

  await studentPage.reload();
  const restoredCard = assignmentCard(studentPage);
  const restoredEditor = restoredCard.getByRole("textbox", { name: "Contenido de la tarea" });
  await expect(restoredEditor).toContainText(/versión elegida desde segunda pestaña/i, { timeout: 30_000 });
  await expect(restoredEditor.locator("img")).toHaveCount(1);
  await expect(restoredCard.getByLabel("Encabezado PDF")).toHaveValue("EDUNEXA · E2E · Encabezado");
  await expect(restoredCard.getByLabel("Pie de página")).toHaveValue("Documento de prueba · Pie");

  // The teacher must not see a student's unsubmitted private draft.
  const teacherContext = await browser.newContext();
  const teacherPage = await teacherContext.newPage();
  await signIn(teacherPage, process.env.E2E_TEACHER_EMAIL, process.env.E2E_TEACHER_PASSWORD);
  const teacherCardBeforeSubmit = assignmentCard(teacherPage);
  await expect(teacherCardBeforeSubmit.getByText("Aún no hay trabajo para revisar")).toBeVisible();
  await expect(teacherCardBeforeSubmit.getByText(/versión elegida desde segunda pestaña/i)).toHaveCount(0);

  // Link the real classroom task to the open quarterly assessment before grading.
  const assignmentConfiguration = teacherCardBeforeSubmit.locator("details").filter({ hasText: "Configurar actividad" });
  await assignmentConfiguration.locator("summary").click();
  await expect(assignmentConfiguration.getByText("Impacto en el boletín")).toBeVisible();
  await assignmentConfiguration.getByLabel("Vincular con una evaluación académica")
    .selectOption(process.env.E2E_ASSESSMENT_ID);
  await assignmentConfiguration.getByRole("button", { name: "Vincular" }).click();
  await expect(assignmentConfiguration.getByText(/Vinculada con Evaluación integradora E2E/)).toBeVisible({ timeout: 30_000 });

  await restoredCard.getByRole("button", { name: "Vista previa PDF" }).click();
  const preview = studentPage.getByRole("dialog", { name: "Vista previa PDF" });
  await expect(preview).toBeVisible();
  await expect(preview.locator("iframe")).toBeVisible();
  const [download] = await Promise.all([
    studentPage.waitForEvent("download"),
    preview.getByRole("button", { name: "Descargar PDF" }).click(),
  ]);
  const pdfPath = await download.path();
  expect(pdfPath).toBeTruthy();
  const pdf = await PDFDocument.load(await readFile(pdfPath));
  expect(pdf.getPageCount()).toBeGreaterThan(1);
  await preview.getByRole("button", { name: "Cerrar vista previa" }).click();

  // Force the first storage upload to fail after the submission text has persisted.
  // Retrying must complete the existing submission, not submit the text a second time.
  let failedFirstPdfUpload = false;
  const failFirstPdfUpload = async (route) => {
    if (!failedFirstPdfUpload) {
      failedFirstPdfUpload = true;
      await route.abort("failed");
      return;
    }
    await route.continue();
  };
  await studentPage.route("**/storage/v1/object/classroom-files/**", failFirstPdfUpload);
  await restoredCard.getByRole("button", { name: /Entregar tarea en PDF|Actualizar entrega y PDF/ }).click();
  await expect(restoredCard.getByText(/falló la carga del PDF/)).toBeVisible({ timeout: 60_000 });
  await expect(restoredCard.getByRole("button", { name: "Completar PDF de la entrega" })).toBeVisible();
  await restoredCard.getByRole("button", { name: "Completar PDF de la entrega" }).click();
  await expect(restoredCard.getByText("¡Tarea entregada! El documento PDF quedó adjunto para tu docente.")).toBeVisible({ timeout: 60_000 });
  await studentPage.unroute("**/storage/v1/object/classroom-files/**", failFirstPdfUpload);
  await teacherPage.reload();

  const teacherCard = assignmentCard(teacherPage);
  await expect(teacherCard.getByText("Seguimiento y corrección")).toBeVisible();
  await teacherCard.getByText("Ver trabajo, calificar y devolver").click();
  await expect(teacherCard.getByText(/1 versiones/)).toBeVisible();
  const fileLink = teacherCard.getByRole("link", { name: /Descargar Tarea-/ });
  await expect(fileLink).toBeVisible();
  await expect(fileLink).toHaveAttribute("href", /^https?:\/\//);
  const [teacherDownload] = await Promise.all([teacherPage.waitForEvent("download"), fileLink.click()]);
  expect(teacherDownload.suggestedFilename()).toMatch(/\.pdf$/i);
  await teacherCard.getByLabel("Nota (%)").fill("95");
  await teacherCard.getByLabel("Devolución para el estudiante").fill("Excelente trabajo. Revisá la bibliografía.");
  await teacherCard.getByRole("button", { name: "Guardar calificación y devolución" }).click();
  await expect(teacherCard.getByText(/Calificación y devolución guardadas/)).toBeVisible({ timeout: 30_000 });

  await studentPage.reload();
  await expect(assignmentCard(studentPage).getByText(/Calificación: 95/)).toBeVisible({ timeout: 30_000 });

  // The teacher submits the closed-period report; a distinct institutional admin
  // closes the period, approves and publishes it. The SQL step verifies the snapshot.
  const reportCardUrl = `/dashboard/${encodeURIComponent(slug)}/report-cards?student=${process.env.E2E_STUDENT_ID}&period=${process.env.E2E_GRADING_PERIOD_ID}`;
  await teacherPage.goto(reportCardUrl);
  await expect(teacherPage.getByRole("heading", { name: "Boletines de calificaciones" })).toBeVisible();

  const adminContext = await browser.newContext();
  const adminPage = await adminContext.newPage();
  await adminPage.goto("/login");
  await adminPage.locator("#email").fill(process.env.E2E_INSTITUTION_ADMIN_EMAIL);
  await adminPage.locator("#password").fill(process.env.E2E_SYNTHETIC_PASSWORD);
  await adminPage.getByRole("button", { name: /Ingresar/ }).click();
  await expect(adminPage).toHaveURL(/\/dashboard(?:$|\/)/, { timeout: 30_000 });
  await adminPage.goto(reportCardUrl);
  await expect(adminPage.getByRole("heading", { name: "Boletines de calificaciones" })).toBeVisible();
  const closePeriodForm = adminPage.locator("form").filter({ has: adminPage.locator('textarea[name="reason"]') }).first();
  await closePeriodForm.getByLabel("Cerrar período de calificación").fill("Cierre institucional E2E con todas las notas completas.");
  await closePeriodForm.getByRole("button", { name: "Cerrar período" }).click();
  await expect(adminPage.getByText(/El período se cerró correctamente/)).toBeVisible({ timeout: 30_000 });

  await teacherPage.reload();
  await expect(teacherPage.getByRole("button", { name: "Enviar a revisión" })).toBeVisible();
  await teacherPage.getByRole("button", { name: "Enviar a revisión" }).click();
  await expect(teacherPage.getByText("El estado del boletín se actualizó correctamente.")).toBeVisible({ timeout: 30_000 });
  await expect(teacherPage.getByText("Enviado a revisión", { exact: true })).toBeVisible();

  await adminPage.reload();
  await expect(adminPage.getByRole("button", { name: "Aprobar boletín" })).toBeVisible();
  await adminPage.getByRole("button", { name: "Aprobar boletín" }).click();
  await expect(adminPage.getByText("El estado del boletín se actualizó correctamente.")).toBeVisible({ timeout: 30_000 });
  await expect(adminPage.getByText("Aprobado", { exact: true })).toBeVisible();
  await adminPage.getByRole("button", { name: "Publicar boletín" }).click();
  await expect(adminPage.getByText("El estado del boletín se actualizó correctamente.")).toBeVisible({ timeout: 30_000 });
  await expect(adminPage.getByText("Publicado", { exact: true })).toBeVisible();
  await expect(adminPage.getByRole("link", { name: /Descargar boletín PDF · v1/ })).toBeVisible();

  await adminContext.close();
  await teacherContext.close();
  await studentContext.close();
});
