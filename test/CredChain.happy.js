const { expect } = require("chai");
const { loadFixture, time } = require("@nomicfoundation/hardhat-toolbox/network-helpers");
const { deployFixture, Status } = require("./fixture");

describe("CredChain - happy paths", function () {
  it("H1 deploys with admin role, name and symbol", async function () {
    const f = await loadFixture(deployFixture);
    expect(await f.c.hasRole(await f.c.DEFAULT_ADMIN_ROLE(), f.admin.address)).to.equal(true);
    expect(await f.c.name()).to.equal("CredChain Credential");
    expect(await f.c.symbol()).to.equal("CRED");
  });

  it("H2 admin adds an issuer", async function () {
    const f = await loadFixture(deployFixture);
    await expect(f.c.addIssuer(f.issuer2.address, "Training Centre"))
      .to.emit(f.c, "IssuerAdded")
      .withArgs(f.issuer2.address, "Training Centre");
    expect(await f.c.hasRole(await f.c.ISSUER_ROLE(), f.issuer2.address)).to.equal(true);
    expect(await f.c.issuerName(f.issuer2.address)).to.equal("Training Centre");
  });

  it("H3 issuer issues a credential", async function () {
    const f = await loadFixture(deployFixture);
    await expect(f.c.connect(f.issuer).issue(f.student.address, f.h("cert-1"), 0, ""))
      .to.emit(f.c, "CredentialIssued")
      .withArgs(1n, f.student.address, f.issuer.address, f.h("cert-1"));
    expect(await f.c.ownerOf(1)).to.equal(f.student.address);
    expect(await f.c.hashToToken(f.h("cert-1"))).to.equal(1n);
    expect(await f.c.balanceOf(f.student.address)).to.equal(1n);
  });

  it("H4 verify returns Valid with token, holder, issuer and issuedAt", async function () {
    const f = await loadFixture(deployFixture);
    await f.c.connect(f.issuer).issue(f.student.address, f.h("cert-1"), 0, "");
    const issuedAt = await time.latest();
    const [status, tokenId, holder, issuer, at] = await f.c.verify(f.h("cert-1"));
    expect(status).to.equal(Status.Valid);
    expect(tokenId).to.equal(1n);
    expect(holder).to.equal(f.student.address);
    expect(issuer).to.equal(f.issuer.address);
    expect(at).to.equal(BigInt(issuedAt));
  });

  it("H5 verify of an unknown hash returns NotFound", async function () {
    const f = await loadFixture(deployFixture);
    const [status, tokenId, holder, issuer, at] = await f.c.verify(f.h("never-issued"));
    expect(status).to.equal(Status.NotFound);
    expect(tokenId).to.equal(0n);
    expect(holder).to.equal(ethers.ZeroAddress);
    expect(issuer).to.equal(ethers.ZeroAddress);
    expect(at).to.equal(0n);
  });

  it("H6 credentialsOf lists a student's tokens", async function () {
    const f = await loadFixture(deployFixture);
    await f.c.connect(f.issuer).issue(f.student.address, f.h("cert-1"), 0, "");
    await f.c.connect(f.issuer).issue(f.student.address, f.h("cert-2"), 0, "");
    expect(await f.c.credentialsOf(f.student.address)).to.deep.equal([1n, 2n]);
    expect(await f.c.credentialsOf(f.student2.address)).to.deep.equal([]);
  });

  it("H7 issuer revokes its own credential", async function () {
    const f = await loadFixture(deployFixture);
    await f.c.connect(f.issuer).issue(f.student.address, f.h("cert-1"), 0, "");
    await expect(f.c.connect(f.issuer).revoke(1, 1)).to.emit(f.c, "CredentialRevoked").withArgs(1n, 1);
    expect((await f.c.verify(f.h("cert-1")))[0]).to.equal(Status.Revoked);
    // not burned: the student still holds the revoked record
    expect(await f.c.ownerOf(1)).to.equal(f.student.address);
  });

  it("H8 admin can revoke any credential", async function () {
    const f = await loadFixture(deployFixture);
    await f.c.connect(f.issuer).issue(f.student.address, f.h("cert-1"), 0, "");
    await expect(f.c.connect(f.admin).revoke(1, 2)).to.emit(f.c, "CredentialRevoked").withArgs(1n, 2);
    expect((await f.c.verify(f.h("cert-1")))[0]).to.equal(Status.Revoked);
  });

  it("H9 credential expires after expiresAt", async function () {
    const f = await loadFixture(deployFixture);
    const now = await time.latest();
    await f.c.connect(f.issuer).issue(f.student.address, f.h("cert-1"), now + 3600, "");
    expect((await f.c.verify(f.h("cert-1")))[0]).to.equal(Status.Valid);
    await time.increase(3601);
    expect((await f.c.verify(f.h("cert-1")))[0]).to.equal(Status.Expired);
  });

  it("H10 batchIssue issues many credentials", async function () {
    const f = await loadFixture(deployFixture);
    const students = [f.student.address, f.student2.address, f.student.address];
    const hashes = ["b-1", "b-2", "b-3"].map((s) => f.h(s));
    const tx = f.c.connect(f.issuer).batchIssue(students, hashes, 0);
    await expect(tx).to.emit(f.c, "CredentialIssued").withArgs(1n, f.student.address, f.issuer.address, hashes[0]);
    await expect(tx).to.emit(f.c, "CredentialIssued").withArgs(2n, f.student2.address, f.issuer.address, hashes[1]);
    await expect(tx).to.emit(f.c, "CredentialIssued").withArgs(3n, f.student.address, f.issuer.address, hashes[2]);
    expect(await f.c.balanceOf(f.student.address)).to.equal(2n);
    expect(await f.c.balanceOf(f.student2.address)).to.equal(1n);
  });

  it("H11 tokenURI returns the stored uri (empty when none)", async function () {
    const f = await loadFixture(deployFixture);
    await f.c.connect(f.issuer).issue(f.student.address, f.h("cert-1"), 0, "ipfs://test");
    await f.c.connect(f.issuer).issue(f.student.address, f.h("cert-2"), 0, "");
    expect(await f.c.tokenURI(1)).to.equal("ipfs://test");
    expect(await f.c.tokenURI(2)).to.equal("");
  });

  it("H12 a suspended issuer's old credentials stay valid", async function () {
    const f = await loadFixture(deployFixture);
    await f.c.connect(f.issuer).issue(f.student.address, f.h("cert-1"), 0, "");
    await expect(f.c.suspendIssuer(f.issuer.address)).to.emit(f.c, "IssuerSuspended").withArgs(f.issuer.address);
    expect(await f.c.hasRole(await f.c.ISSUER_ROLE(), f.issuer.address)).to.equal(false);
    expect((await f.c.verify(f.h("cert-1")))[0]).to.equal(Status.Valid);
  });

  it("H13 getCredential returns the full record", async function () {
    const f = await loadFixture(deployFixture);
    const now = await time.latest();
    await f.c.connect(f.issuer).issue(f.student.address, f.h("cert-1"), now + 1000, "");
    const cred = await f.c.getCredential(1);
    expect(cred.docHash).to.equal(f.h("cert-1"));
    expect(cred.issuer).to.equal(f.issuer.address);
    expect(cred.expiresAt).to.equal(BigInt(now + 1000));
    expect(cred.revoked).to.equal(false);
  });

  it("H14 pause and unpause restore issuing", async function () {
    const f = await loadFixture(deployFixture);
    await f.c.pause();
    expect(await f.c.paused()).to.equal(true);
    await f.c.unpause();
    await expect(f.c.connect(f.issuer).issue(f.student.address, f.h("cert-1"), 0, "")).to.emit(f.c, "CredentialIssued");
  });

  it("H15 supports ERC-721, ERC-165 and AccessControl interfaces", async function () {
    const f = await loadFixture(deployFixture);
    expect(await f.c.supportsInterface("0x80ac58cd")).to.equal(true); // ERC721
    expect(await f.c.supportsInterface("0x01ffc9a7")).to.equal(true); // ERC165
    expect(await f.c.supportsInterface("0x7965db0b")).to.equal(true); // IAccessControl
    expect(await f.c.supportsInterface("0xffffffff")).to.equal(false);
  });
});
