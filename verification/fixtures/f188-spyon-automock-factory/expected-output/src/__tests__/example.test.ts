import { expect, it, vi } from "vitest";
import { RestClient } from "@utils/restClient";

vi.mock("@utils/restClient", () => ({
  RestClient: { fetch: vi.fn() },
}));

it("creates a card token", async () => {
  const spyFetch = vi.spyOn(RestClient, "fetch");

  expect(spyFetch).toHaveBeenCalledWith("/v1/card_tokens");
});
