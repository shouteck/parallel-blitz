import { RestClient } from "@utils/restClient";

jest.mock("@utils/restClient");

it("creates a card token", async () => {
  const spyFetch = jest.spyOn(OtherClient, "fetch");

  expect(spyFetch).toHaveBeenCalledWith("/v1/card_tokens");
});
