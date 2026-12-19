import assert from "node:assert/strict";
import test from "node:test";
import { parseGpuInventory, processTreeRssBytes } from "./bench.mjs";

test("parseGpuInventory extracts Windows, macOS and Linux GPU descriptors cleanly", () => {
  assert.deepEqual(parseGpuInventory("win32", JSON.stringify({Name: "NVIDIA GeForce RTX 5060 Ti", DriverVersion: "32.0.16.2114"})),
    [{name: "NVIDIA GeForce RTX 5060 Ti", driver: "32.0.16.2114"}]);

  const macJson = JSON.stringify({
    SPDisplaysDataType: [{
      _name: "Apple M3",
      spdisplays_metal: "spdisplays_supported",
      sppci_cores: "8",
      sppci_model: "Apple M3",
    }],
  });
  assert.deepEqual(parseGpuInventory("darwin", macJson),
    [{name: "Apple M3", cores: 8, metal: "spdisplays_supported"}]);

  assert.deepEqual(parseGpuInventory("linux", "NVIDIA A100-SXM4-40GB, 550.90.07\n", "nvidia-smi"),
    [{name: "NVIDIA A100-SXM4-40GB", driver: "550.90.07"}]);

  const lspci = [
    "00:00.0 Host bridge: Intel Corporation Device 4660",
    "00:02.0 VGA compatible controller: Intel Corporation Alder Lake-P Integrated Graphics Controller (rev 0c)",
  ].join("\n");
  assert.deepEqual(parseGpuInventory("linux", lspci, "lspci"),
    [{name: "Intel Corporation Alder Lake-P Integrated Graphics Controller (rev 0c)"}]);

  assert.equal(parseGpuInventory("darwin", ""), "unverified");
  assert.equal(parseGpuInventory("darwin", "{bad json"), "unverified");
});

test("processTreeRssBytes sums root and descendant RSS in bytes while ignoring unrelated processes", () => {
  const psOutput = [
    "  100     1  20480",
    "  200   100  51200",
    "  201   100  10240",
    "  300   200 102400",
    "  999     1  99999",
  ].join("\n");
  assert.equal(processTreeRssBytes(100, psOutput), (20480 + 51200 + 10240 + 102400) * 1024);
  assert.equal(processTreeRssBytes(200, psOutput), (51200 + 102400) * 1024);
  assert.equal(processTreeRssBytes(404, psOutput), null);
});
