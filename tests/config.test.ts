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

test("OAUTH exige e-mail verificado por padrão", () => {
  const base = { URL_PUBLICA: "https://a.b", OAUTH_EMISSOR: "https://x.y", OAUTH_AUDIENCIA: "aud" };
  expect(carregarConfig(base).oauth?.exigirEmailVerificado).toBe(true);
  expect(carregarConfig({ ...base, OAUTH_EXIGIR_EMAIL_VERIFICADO: "true" }).oauth?.exigirEmailVerificado).toBe(true);
  expect(carregarConfig({ ...base, OAUTH_EXIGIR_EMAIL_VERIFICADO: "false" }).oauth?.exigirEmailVerificado).toBe(false);
});

test("OAUTH_EXIGIR_EMAIL_VERIFICADO com valor estranho é erro com o nome da variável", () => {
  expect(() =>
    carregarConfig({
      URL_PUBLICA: "https://a.b",
      OAUTH_EMISSOR: "https://x.y",
      OAUTH_AUDIENCIA: "aud",
      OAUTH_EXIGIR_EMAIL_VERIFICADO: "talvez",
    }),
  ).toThrow(/OAUTH_EXIGIR_EMAIL_VERIFICADO/);
});

test("espelho: padrões de cores, status cancelada e pasta", () => {
  const c = carregarConfig({ URL_PUBLICA: "https://a.b", GOOGLE_CALENDAR_ID: "cal" });
  expect(c.espelho?.cores.ceccarelli).toBe("9");
  expect(c.espelho?.statusCancelada).toEqual([]);
  expect(c.espelho?.pastaCredenciais).toBe(".");
});

test("espelho: CORES_JSON, STATUS_CANCELADA e PASTA_GOOGLE", () => {
  const c = carregarConfig({
    URL_PUBLICA: "https://a.b",
    GOOGLE_CALENDAR_ID: "cal",
    CORES_JSON: '{"silva":"2"}',
    STATUS_CANCELADA: "3, 7",
    PASTA_GOOGLE: "/etc/g",
  });
  expect(c.espelho?.cores).toEqual({ silva: "2" });
  expect(c.espelho?.statusCancelada).toEqual([3, 7]);
  expect(c.espelho?.pastaCredenciais).toBe("/etc/g");
});

test("espelho: CORES_JSON e STATUS_CANCELADA inválidos são erro com o nome da variável", () => {
  const base = { URL_PUBLICA: "https://a.b", GOOGLE_CALENDAR_ID: "cal" };
  expect(() => carregarConfig({ ...base, CORES_JSON: "{quebrado" })).toThrow(/CORES_JSON/);
  expect(() => carregarConfig({ ...base, CORES_JSON: '{"a":1}' })).toThrow(/CORES_JSON/);
  expect(() => carregarConfig({ ...base, STATUS_CANCELADA: "3,x" })).toThrow(/STATUS_CANCELADA/);
});

test("espelho: chaves de CORES_JSON são normalizadas para minúsculas", () => {
  const c = carregarConfig({ URL_PUBLICA: "https://a.b", GOOGLE_CALENDAR_ID: "cal", CORES_JSON: '{"Silva":"2","GÁLVEZ":"10"}' });
  expect(c.espelho?.cores).toEqual({ silva: "2", gálvez: "10" });
});

test("ESCUTA_EXTRA: ausente é null; IPv4 de rede privada é aceito", () => {
  const base = { URL_PUBLICA: "https://a.b" };
  expect(carregarConfig(base).escutaExtra).toBeNull();
  expect(carregarConfig({ ...base, ESCUTA_EXTRA: "172.18.0.1" }).escutaExtra).toBe("172.18.0.1");
  expect(carregarConfig({ ...base, ESCUTA_EXTRA: " 10.0.0.1 " }).escutaExtra).toBe("10.0.0.1");
  expect(carregarConfig({ ...base, ESCUTA_EXTRA: "192.168.1.5" }).escutaExtra).toBe("192.168.1.5");
});

test("ESCUTA_EXTRA recusa endereço público, todas as interfaces e texto estranho", () => {
  const base = { URL_PUBLICA: "https://a.b" };
  for (const v of ["0.0.0.0", "72.1.2.3", "172.32.0.1", "::", "localhost", "172.18.0.256"]) {
    expect(() => carregarConfig({ ...base, ESCUTA_EXTRA: v })).toThrow(/ESCUTA_EXTRA/);
  }
});
