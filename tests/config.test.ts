import { expect, test } from "vitest";
import { carregarConfig } from "../src/config.js";

test("padrões", () => {
  const c = carregarConfig({ URL_PUBLICA: "https://agenda.exemplo.com" });
  expect(c.porta).toBe(8787);
  expect(c.adaptador).toBe("sessao");
  expect(c.oauth).toBeNull();
  expect(c.espelho).toBeNull();
  expect(c.aviso).toBeNull();
});

test("URL_PUBLICA ausente é erro com o nome da variável", () => {
  expect(() => carregarConfig({})).toThrow(/URL_PUBLICA/);
});

test("OAUTH pela metade é erro", () => {
  expect(() =>
    carregarConfig({ URL_PUBLICA: "https://a.b", OAUTH_EMISSOR: "https://x.y" }),
  ).toThrow(/OAUTH_AUDIENCIA/);
});
