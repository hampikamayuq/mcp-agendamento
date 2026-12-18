// Deve ser o primeiro import de servidor.ts: a detecção de mudanças do espelho depende do fuso do processo.
// Com ESM os imports são içados, então a atribuição precisa morar num módulo próprio.
process.env.TZ = "America/Sao_Paulo";

export {};
