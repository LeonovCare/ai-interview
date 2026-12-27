import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { getDeviceIdentity } from "@/lib/tauri";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

it("shares concurrent identity lookups and caches only a usable result", async () => {
  const identity = { name: "desktop", fingerprint: "test-device" };
  vi.mocked(invoke)
    .mockRejectedValueOnce(new Error("IPC unavailable"))
    .mockResolvedValueOnce({ ...identity, fingerprint: " " })
    .mockResolvedValueOnce(identity);

  await expect(getDeviceIdentity()).rejects.toThrow("IPC unavailable");
  await expect(getDeviceIdentity()).resolves.toMatchObject({ fingerprint: " " });
  const results = await Promise.all([getDeviceIdentity(), getDeviceIdentity()]);
  expect(results).toEqual([identity, identity]);
  expect(await getDeviceIdentity()).toEqual(identity);
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(invoke).toHaveBeenCalledWith("get_device_identity");
});
