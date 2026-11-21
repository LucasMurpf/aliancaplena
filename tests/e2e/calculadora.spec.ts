import { expect, test } from "@playwright/test";
import { TESOUREIRO } from "./dados";
import { entrar } from "./entrar";

test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

test("no celular: registra oferta em espécie sem exigir observação de diferença", async ({ page }) => {
  await entrar(page, TESOUREIRO.email, TESOUREIRO.senha);

  await page.getByRole("button", { name: "Abrir menu" }).click();
  await page.getByRole("navigation", { name: "Menu principal" }).getByRole("link", { name: /Calculadora/ }).click();
  await expect(page).toHaveURL(/\/calculadora$/);
  await page.getByRole("link", { name: /Nova contagem/ }).first().click();
  await expect(page).toHaveURL(/\/calculadora\/nova/);

  await expect(page.locator("#conta")).toContainText("Caixa");
  await page.getByLabel("R$ 2,00", { exact: true }).fill("1");

  const registrar = page.getByRole("button", { name: "Registrar oferta no caixa" });
  await expect(registrar).toBeEnabled();
  await registrar.click();

  await expect(page).toHaveURL(/\/calculadora\/[^/]+\?salvo=1/);
  await expect(page.getByText("Contagem registrada")).toBeVisible();
});

test("no celular: adiciona múltiplos Pix e soma espécie + Pix no total da oferta", async ({ page }) => {
  await entrar(page, TESOUREIRO.email, TESOUREIRO.senha);
  await page.goto("/calculadora/nova");

  const barra = page.locator("dl").last();
  await page.getByLabel("R$ 2,00", { exact: true }).fill("1");

  await page.getByLabel("Pix 1", { exact: true }).fill("50,00");
  // Enter passa para o próximo Pix e não registra a contagem.
  await page.getByLabel("Pix 1", { exact: true }).press("Enter");
  await expect(page.getByLabel("Pix 2", { exact: true })).toBeFocused();
  await page.getByLabel("Pix 2", { exact: true }).fill("12,50");
  await page.getByRole("button", { name: "Adicionar outro Pix" }).click();
  await page.getByLabel("Pix 3", { exact: true }).fill("99,00");
  await page.getByRole("button", { name: "Remover Pix 3" }).click();

  await expect(barra).toContainText("R$ 2,00");
  await expect(barra).toContainText("R$ 62,50");
  await expect(barra).toContainText("R$ 64,50");

  await page.getByRole("button", { name: "Registrar oferta no caixa" }).click();
  await expect(page).toHaveURL(/\/calculadora\/[^/]+\?salvo=1/);
  await expect(page.getByText("Contagem registrada")).toBeVisible();
});