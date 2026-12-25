# CredChain in Remix

The deployed contract and its 29 unit tests, ready for the [Remix IDE](https://remix.ethereum.org).
The code is the same as [`contracts/CredChain.sol`](../contracts/CredChain.sol). Only the import lines differ: they pin OpenZeppelin 5.6.1 so Remix fetches the right version by itself.

## Compile

1. Create a blank Remix workspace and upload `contracts`, `tests` and `compiler_config.json` from this folder, keeping the layout.
2. In the Solidity compiler tab choose **0.8.24**, optimization **on, 200 runs**, EVM version **cancun** (or tick *Use configuration file* and pick `compiler_config.json`).

These settings matter. With an older EVM version you get `Function "mcopy" not found`, and without the optimizer the test contracts are too large to deploy.

## Test

Activate the **Solidity Unit Testing** plugin, select `CredChain_happy_test.sol` and `CredChain_security_test.sol`, and click **Run**. Expect 15 and 14 passing tests.

## Try it in Remix VM

Pick the **Remix VM** environment (Cancun or newer) and use account 1 as admin, 2 as issuer, 3 as student and 4 as outsider.

| Sample text | keccak256 hash |
|---|---|
| CredChain demo: Ahmad - BSc Computer Engineering 2026 | `0xf8150949b6a546c0cc19d94affb0228800f7ba1166a2e7cd7013193cf2801866` |
| CredChain demo: Sara - BSc Cybersecurity 2026 | `0x549af4daaca0ea602626fba17ec1513e39ee397349ea9f036cf816c49256aab0` |

1. Account 1: deploy with its own address as `admin`, then `addIssuer(<account 2>, "Faculty of Engineering")`.
2. Account 2: `issue(<account 3>, <first hash>, 0, "")`.
3. Anyone: `verify(<first hash>)` returns status `1` (valid).
4. Account 3: `transferFrom(<account 3>, <account 4>, 1)` fails with `Soulbound()`.
5. Account 2: `revoke(1, 2)`, then `verify` returns status `2` (revoked).
6. Account 4: `issue(...)` fails with `AccessControlUnauthorizedAccount`.

Status codes: 0 not found, 1 valid, 2 revoked, 3 expired.

## `verify/`

The exact compiler input and constructor argument used to verify the Sepolia deployment on Etherscan.
