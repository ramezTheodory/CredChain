const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-toolbox/network-helpers");
const { deployFixture, Status } = require("./fixture");

describe("CredChain - failures, permissions and security", function () {
  describe("constructor", function () {
    it("S1 rejects a zero admin", async function () {
      const F = await ethers.getContractFactory("CredChain");
      await expect(F.deploy(ethers.ZeroAddress)).to.be.revertedWithCustomError(F, "ZeroAddress");
    });
  });

  describe("admin-only functions", function () {
    it("S2 outsider cannot addIssuer, suspendIssuer, pause or unpause", async function () {
      const f = await loadFixture(deployFixture);
      const ADMIN = await f.c.DEFAULT_ADMIN_ROLE();
      const o = f.c.connect(f.outsider);
      for (const call of [
        () => o.addIssuer(f.outsider.address, "Fake"),
        () => o.suspendIssuer(f.issuer.address),
        () => o.pause(),
      ]) {
        await expect(call()).to.be.revertedWithCustomError(f.c, "AccessControlUnauthorizedAccount").withArgs(f.outsider.address, ADMIN);
      }
      await f.c.pause();
      await expect(o.unpause()).to.be.revertedWithCustomError(f.c, "AccessControlUnauthorizedAccount").withArgs(f.outsider.address, ADMIN);
    });

    it("S3 an issuer is not an admin", async function () {
      const f = await loadFixture(deployFixture);
      await expect(f.c.connect(f.issuer).addIssuer(f.issuer2.address, "X")).to.be.revertedWithCustomError(f.c, "AccessControlUnauthorizedAccount");
    });

    it("S4 addIssuer rejects the zero address", async function () {
      const f = await loadFixture(deployFixture);
      await expect(f.c.addIssuer(ethers.ZeroAddress, "X")).to.be.revertedWithCustomError(f.c, "ZeroAddress");
    });

    it("S5 only the admin can grant roles directly", async function () {
      const f = await loadFixture(deployFixture);
      const ISSUER = await f.c.ISSUER_ROLE();
      await expect(f.c.connect(f.issuer).grantRole(ISSUER, f.outsider.address)).to.be.revertedWithCustomError(f.c, "AccessControlUnauthorizedAccount");
    });
  });

  describe("issue / batchIssue", function () {
    it("S6 non-issuer cannot issue or batchIssue", async function () {
      const f = await loadFixture(deployFixture);
      const ISSUER = await f.c.ISSUER_ROLE();
      await expect(f.c.connect(f.outsider).issue(f.student.address, f.h("x"), 0, ""))
        .to.be.revertedWithCustomError(f.c, "AccessControlUnauthorizedAccount").withArgs(f.outsider.address, ISSUER);
      await expect(f.c.connect(f.outsider).batchIssue([f.student.address], [f.h("x")], 0))
        .to.be.revertedWithCustomError(f.c, "AccessControlUnauthorizedAccount");
    });

    it("S7 the admin itself cannot issue without ISSUER_ROLE", async function () {
      const f = await loadFixture(deployFixture);
      await expect(f.c.issue(f.student.address, f.h("x"), 0, "")).to.be.revertedWithCustomError(f.c, "AccessControlUnauthorizedAccount");
    });

    it("S8 a suspended issuer cannot issue", async function () {
      const f = await loadFixture(deployFixture);
      await f.c.suspendIssuer(f.issuer.address);
      await expect(f.c.connect(f.issuer).issue(f.student.address, f.h("x"), 0, "")).to.be.revertedWithCustomError(f.c, "AccessControlUnauthorizedAccount");
    });

    it("S9 rejects zero student and zero hash", async function () {
      const f = await loadFixture(deployFixture);
      await expect(f.c.connect(f.issuer).issue(ethers.ZeroAddress, f.h("x"), 0, "")).to.be.revertedWithCustomError(f.c, "ZeroAddress");
      await expect(f.c.connect(f.issuer).issue(f.student.address, ethers.ZeroHash, 0, "")).to.be.revertedWithCustomError(f.c, "ZeroHash");
    });

    it("S10 rejects a duplicate hash, also from a different issuer", async function () {
      const f = await loadFixture(deployFixture);
      await f.c.addIssuer(f.issuer2.address, "Other");
      await f.c.connect(f.issuer).issue(f.student.address, f.h("dup"), 0, "");
      await expect(f.c.connect(f.issuer).issue(f.student2.address, f.h("dup"), 0, ""))
        .to.be.revertedWithCustomError(f.c, "DuplicateHash").withArgs(f.h("dup"));
      await expect(f.c.connect(f.issuer2).issue(f.student2.address, f.h("dup"), 0, ""))
        .to.be.revertedWithCustomError(f.c, "DuplicateHash").withArgs(f.h("dup"));
    });

    it("S11 rejects an expiry in the past or equal to the block time", async function () {
      const f = await loadFixture(deployFixture);
      const now = await time.latest();
      await expect(f.c.connect(f.issuer).issue(f.student.address, f.h("x"), now - 1, "")).to.be.revertedWithCustomError(f.c, "InvalidExpiry");
      await time.setNextBlockTimestamp(now + 10);
      await expect(f.c.connect(f.issuer).issue(f.student.address, f.h("x"), now + 10, "")).to.be.revertedWithCustomError(f.c, "InvalidExpiry");
    });

    it("S12 batchIssue rejects mismatched lengths", async function () {
      const f = await loadFixture(deployFixture);
      await expect(f.c.connect(f.issuer).batchIssue([f.student.address, f.student2.address], [f.h("a")], 0))
        .to.be.revertedWithCustomError(f.c, "LengthMismatch");
    });

    it("S13 batchIssue accepts 50 and rejects 51 (block-gas DoS cap)", async function () {
      const f = await loadFixture(deployFixture);
      const mk = (n, p) => [Array(n).fill(f.student.address), Array.from({ length: n }, (_, i) => f.h(`${p}-${i}`))];
      const [s51, h51] = mk(51, "big");
      await expect(f.c.connect(f.issuer).batchIssue(s51, h51, 0)).to.be.revertedWithCustomError(f.c, "BatchTooLarge").withArgs(51n);
      const [s50, h50] = mk(50, "ok");
      await f.c.connect(f.issuer).batchIssue(s50, h50, 0);
      expect(await f.c.balanceOf(f.student.address)).to.equal(50n);
    });

    it("S14 batchIssue is atomic: one bad entry reverts the whole batch", async function () {
      const f = await loadFixture(deployFixture);
      await expect(
        f.c.connect(f.issuer).batchIssue([f.student.address, f.student2.address], [f.h("a"), f.h("a")], 0)
      ).to.be.revertedWithCustomError(f.c, "DuplicateHash");
      expect(await f.c.balanceOf(f.student.address)).to.equal(0n);
      expect((await f.c.verify(f.h("a")))[0]).to.equal(Status.NotFound);
    });

    it("S15 can mint to a contract that is not an ERC721 receiver (_mint, no callback)", async function () {
      const f = await loadFixture(deployFixture);
      const target = await f.c.getAddress(); // any contract without onERC721Received
      await f.c.connect(f.issuer).issue(target, f.h("to-contract"), 0, "");
      expect(await f.c.ownerOf(1)).to.equal(target);
    });
  });

  describe("revoke", function () {
    async function issuedFixture() {
      const f = await deployFixture();
      await f.c.addIssuer(f.issuer2.address, "Other");
      await f.c.connect(f.issuer).issue(f.student.address, f.h("cert-1"), 0, "");
      return f;
    }

    it("S16 another issuer cannot revoke", async function () {
      const f = await loadFixture(issuedFixture);
      await expect(f.c.connect(f.issuer2).revoke(1, 1)).to.be.revertedWithCustomError(f.c, "NotIssuerOf").withArgs(1n);
    });

    it("S17 outsider and the student cannot revoke", async function () {
      const f = await loadFixture(issuedFixture);
      await expect(f.c.connect(f.outsider).revoke(1, 1)).to.be.revertedWithCustomError(f.c, "NotIssuerOf").withArgs(1n);
      await expect(f.c.connect(f.student).revoke(1, 1)).to.be.revertedWithCustomError(f.c, "NotIssuerOf").withArgs(1n);
    });

    it("S18 a suspended issuer can no longer revoke, but the admin can", async function () {
      const f = await loadFixture(issuedFixture);
      await f.c.suspendIssuer(f.issuer.address);
      await expect(f.c.connect(f.issuer).revoke(1, 2)).to.be.revertedWithCustomError(f.c, "NotIssuerOf").withArgs(1n);
      await expect(f.c.connect(f.admin).revoke(1, 2)).to.emit(f.c, "CredentialRevoked").withArgs(1n, 2);
    });

    it("S19 cannot revoke twice", async function () {
      const f = await loadFixture(issuedFixture);
      await f.c.connect(f.issuer).revoke(1, 1);
      await expect(f.c.connect(f.issuer).revoke(1, 2)).to.be.revertedWithCustomError(f.c, "AlreadyRevoked").withArgs(1n);
    });

    it("S20 rejects reason 0 and 4", async function () {
      const f = await loadFixture(issuedFixture);
      await expect(f.c.connect(f.issuer).revoke(1, 0)).to.be.revertedWithCustomError(f.c, "InvalidReason");
      await expect(f.c.connect(f.issuer).revoke(1, 4)).to.be.revertedWithCustomError(f.c, "InvalidReason");
    });

    it("S21 revoking a token that does not exist reverts", async function () {
      const f = await loadFixture(issuedFixture);
      await expect(f.c.revoke(99, 1)).to.be.revertedWithCustomError(f.c, "ERC721NonexistentToken").withArgs(99n);
    });

    it("S22 Revoked takes priority over Expired", async function () {
      const f = await loadFixture(deployFixture);
      const now = await time.latest();
      await f.c.connect(f.issuer).issue(f.student.address, f.h("e"), now + 100, "");
      await time.increase(101);
      await f.c.connect(f.issuer).revoke(1, 1);
      expect((await f.c.verify(f.h("e")))[0]).to.equal(Status.Revoked);
    });
  });

  describe("soulbound", function () {
    async function issuedFixture() {
      const f = await deployFixture();
      await f.c.connect(f.issuer).issue(f.student.address, f.h("cert-1"), 0, "");
      return f;
    }

    it("S23 transferFrom by the owner reverts Soulbound", async function () {
      const f = await loadFixture(issuedFixture);
      await expect(f.c.connect(f.student).transferFrom(f.student.address, f.outsider.address, 1)).to.be.revertedWithCustomError(f.c, "Soulbound");
    });

    it("S24 both safeTransferFrom overloads revert Soulbound", async function () {
      const f = await loadFixture(issuedFixture);
      const s = f.c.connect(f.student);
      await expect(s["safeTransferFrom(address,address,uint256)"](f.student.address, f.outsider.address, 1)).to.be.revertedWithCustomError(f.c, "Soulbound");
      await expect(s["safeTransferFrom(address,address,uint256,bytes)"](f.student.address, f.outsider.address, 1, "0x")).to.be.revertedWithCustomError(f.c, "Soulbound");
    });

    it("S25 approve succeeds but the approved spender still cannot transfer", async function () {
      const f = await loadFixture(issuedFixture);
      await f.c.connect(f.student).approve(f.outsider.address, 1);
      await f.c.connect(f.student).setApprovalForAll(f.outsider.address, true);
      await expect(f.c.connect(f.outsider).transferFrom(f.student.address, f.outsider.address, 1)).to.be.revertedWithCustomError(f.c, "Soulbound");
      expect(await f.c.ownerOf(1)).to.equal(f.student.address);
    });
  });

  describe("pause", function () {
    it("S26 pause blocks issue, batchIssue and issuer revoke but not verify", async function () {
      const f = await loadFixture(deployFixture);
      await f.c.connect(f.issuer).issue(f.student.address, f.h("cert-1"), 0, "");
      await expect(f.c.pause()).to.emit(f.c, "Paused").withArgs(f.admin.address);
      await expect(f.c.connect(f.issuer).issue(f.student.address, f.h("x"), 0, "")).to.be.revertedWithCustomError(f.c, "EnforcedPause");
      await expect(f.c.connect(f.issuer).batchIssue([f.student.address], [f.h("y")], 0)).to.be.revertedWithCustomError(f.c, "EnforcedPause");
      await expect(f.c.connect(f.issuer).revoke(1, 1)).to.be.revertedWithCustomError(f.c, "EnforcedPause");
      expect((await f.c.verify(f.h("cert-1")))[0]).to.equal(Status.Valid);
    });

    it("S26b the admin can still revoke while paused (emergency clean-up)", async function () {
      const f = await loadFixture(deployFixture);
      await f.c.connect(f.issuer).issue(f.student.address, f.h("cert-1"), 0, "");
      await f.c.pause();
      await expect(f.c.connect(f.admin).revoke(1, 2)).to.emit(f.c, "CredentialRevoked").withArgs(1n, 2);
      expect((await f.c.verify(f.h("cert-1")))[0]).to.equal(Status.Revoked);
    });

    it("S27 cannot pause twice or unpause when not paused", async function () {
      const f = await loadFixture(deployFixture);
      await expect(f.c.unpause()).to.be.revertedWithCustomError(f.c, "ExpectedPause");
      await f.c.pause();
      await expect(f.c.pause()).to.be.revertedWithCustomError(f.c, "EnforcedPause");
    });
  });

  describe("views on missing tokens", function () {
    it("S28 getCredential, tokenURI and ownerOf revert for an unknown id", async function () {
      const f = await loadFixture(deployFixture);
      await expect(f.c.getCredential(1)).to.be.revertedWithCustomError(f.c, "ERC721NonexistentToken").withArgs(1n);
      await expect(f.c.tokenURI(1)).to.be.revertedWithCustomError(f.c, "ERC721NonexistentToken").withArgs(1n);
      await expect(f.c.ownerOf(1)).to.be.revertedWithCustomError(f.c, "ERC721NonexistentToken").withArgs(1n);
    });
  });
});
