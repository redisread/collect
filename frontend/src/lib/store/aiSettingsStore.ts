export interface AiProfile {
  id: string;
  name: string;
  kind: "deepseek" | "openai-compatible";
  baseUrl: string;
  model: string;
  revision: string;
  updatedAt: string;
  hasKey: boolean;
}
