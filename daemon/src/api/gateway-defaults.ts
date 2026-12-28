/** Hosted OpenAI-compatible gateways. Keep credentials local to each form or settings object. */
export function defaultKeyedGateways() {
  return {
    deepseek: {
      api_key: "",
      base_url: "https://api.deepseek.com",
      model: "deepseek-v4-flash",
    },
    cheaperinference: {
      api_key: "",
      base_url: "https://api.cheaperinference.com/v1",
      model: "gpt-5.4-mini",
    },
    requesty: {
      api_key: "",
      base_url: "https://router.requesty.ai/v1",
      model: "openai/gpt-4o-mini",
    },
    xindu: {
      api_key: "",
      base_url: "https://xindu.xyz/v1",
      model: "gpt-6.3-astra",
    },
  };
}
