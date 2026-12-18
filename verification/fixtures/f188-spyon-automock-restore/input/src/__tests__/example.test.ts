import { RestClient } from "@utils/restClient";

jest.mock("@utils/restClient");

it("creates a card token", async () => {
  const spyFetch = jest.spyOn(RestClient, "fetch");

  expect(spyFetch).toHaveBeenCalledWith("/v1/card_tokens");
  spyFetch.mockRestore();
});
