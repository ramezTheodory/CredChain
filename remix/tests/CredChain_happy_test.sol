// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Remix: Solidity Unit Testing plugin -> select this file -> Run. (happy paths and permissions, tests 01-15)
// remix_tests.sol is injected by Remix automatically.
import "remix_tests.sol";
import "./CredChainTestBase.sol";

contract CredChainHappyTest is CredChainTestBase {

    // Remix only runs a beforeEach declared in the test contract itself, so forward to the base.
    function beforeEach() public override {
        super.beforeEach();
    }
    // ------------------------------------------------------------------
    // Happy paths
    // ------------------------------------------------------------------

    function test01_deployRolesNameSymbol() public {
        Assert.ok(c.hasRole(c.DEFAULT_ADMIN_ROLE(), address(admin)), "admin has DEFAULT_ADMIN_ROLE");
        Assert.equal(c.name(), "CredChain Credential", "name");
        Assert.equal(c.symbol(), "CRED", "symbol");
    }

    function test02_adminAddsIssuer() public {
        Assert.ok(succeeds(admin, abi.encodeCall(CredChain.addIssuer, (address(issuer2), "Training Centre"))), "addIssuer");
        Assert.ok(c.hasRole(c.ISSUER_ROLE(), address(issuer2)), "issuer2 has ISSUER_ROLE");
        Assert.equal(c.issuerName(address(issuer2)), "Training Centre", "issuer name stored");
    }

    function test03_issuerIssues() public {
        Assert.ok(issueAs(issuer, address(student), "cert-1"), "issue");
        Assert.equal(c.ownerOf(1), address(student), "student owns token 1");
        Assert.equal(c.hashToToken(h("cert-1")), uint256(1), "hash maps to token 1");
        Assert.equal(c.balanceOf(address(student)), uint256(1), "balance 1");
    }

    function test04_verifyValid() public {
        issueAs(issuer, address(student), "cert-1");
        (CredChain.Status s, uint256 id, address holder, address iss, uint64 at) = c.verify(h("cert-1"));
        Assert.equal(uint256(s), uint256(1), "Valid");
        Assert.equal(id, uint256(1), "token id");
        Assert.equal(holder, address(student), "holder");
        Assert.equal(iss, address(issuer), "issuer");
        Assert.equal(uint256(at), block.timestamp, "issuedAt");
    }

    function test05_verifyNotFound() public {
        (CredChain.Status s, uint256 id, address holder, , ) = c.verify(h("never-issued"));
        Assert.equal(uint256(s), uint256(0), "NotFound");
        Assert.equal(id, uint256(0), "token id 0");
        Assert.equal(holder, address(0), "no holder");
    }

    function test06_credentialsOf() public {
        issueAs(issuer, address(student), "cert-1");
        issueAs(issuer, address(student), "cert-2");
        uint256[] memory ids = c.credentialsOf(address(student));
        Assert.equal(ids.length, uint256(2), "two tokens");
        Assert.equal(ids[0], uint256(1), "first id");
        Assert.equal(ids[1], uint256(2), "second id");
    }

    function test07_issuerRevokesOwn() public {
        issueAs(issuer, address(student), "cert-1");
        Assert.ok(succeeds(issuer, abi.encodeCall(CredChain.revoke, (1, 1))), "revoke");
        Assert.equal(status("cert-1"), uint256(2), "Revoked");
        Assert.equal(c.ownerOf(1), address(student), "not burned");
    }

    function test08_adminRevokesAny() public {
        issueAs(issuer, address(student), "cert-1");
        Assert.ok(succeeds(admin, abi.encodeCall(CredChain.revoke, (1, 2))), "admin revoke");
        Assert.equal(status("cert-1"), uint256(2), "Revoked");
    }

    function test09_batchIssue() public {
        address[] memory s = new address[](3);
        bytes32[] memory hs = new bytes32[](3);
        (s[0], s[1], s[2]) = (address(student), address(student2), address(student));
        (hs[0], hs[1], hs[2]) = (h("b-1"), h("b-2"), h("b-3"));
        Assert.ok(succeeds(issuer, abi.encodeCall(CredChain.batchIssue, (s, hs, 0))), "batch");
        Assert.equal(c.balanceOf(address(student)), uint256(2), "student has 2");
        Assert.equal(c.balanceOf(address(student2)), uint256(1), "student2 has 1");
        Assert.equal(c.ownerOf(2), address(student2), "token 2 owner");
    }

    function test10_tokenURI() public {
        succeeds(issuer, abi.encodeCall(CredChain.issue, (address(student), h("cert-1"), 0, "ipfs://test")));
        Assert.equal(c.tokenURI(1), "ipfs://test", "uri stored");
    }

    function test11_suspendedIssuersOldCredentialsStayValid() public {
        issueAs(issuer, address(student), "cert-1");
        Assert.ok(succeeds(admin, abi.encodeCall(CredChain.suspendIssuer, (address(issuer)))), "suspend");
        Assert.ok(!c.hasRole(c.ISSUER_ROLE(), address(issuer)), "role removed");
        Assert.equal(status("cert-1"), uint256(1), "still Valid");
    }

    function test12_getCredential() public {
        uint64 exp = uint64(block.timestamp + 1 days);
        succeeds(issuer, abi.encodeCall(CredChain.issue, (address(student), h("cert-1"), exp, "")));
        CredChain.Credential memory cr = c.getCredential(1);
        Assert.equal(cr.docHash, h("cert-1"), "hash");
        Assert.equal(cr.issuer, address(issuer), "issuer");
        Assert.equal(uint256(cr.expiresAt), uint256(exp), "expiry");
        Assert.ok(!cr.revoked, "not revoked");
    }

    // ------------------------------------------------------------------
    // Permissions
    // ------------------------------------------------------------------

    function test13_outsiderCannotUseAdminFunctions() public {
        bytes4 E = IAccessControl.AccessControlUnauthorizedAccount.selector;
        Assert.ok(reverts(outsider, abi.encodeCall(CredChain.addIssuer, (address(outsider), "Fake")), E), "addIssuer");
        Assert.ok(reverts(outsider, abi.encodeCall(CredChain.suspendIssuer, (address(issuer))), E), "suspendIssuer");
        Assert.ok(reverts(outsider, abi.encodeCall(CredChain.pause, ()), E), "pause");
        Assert.ok(reverts(issuer, abi.encodeCall(CredChain.addIssuer, (address(issuer2), "X")), E), "issuer is not admin");
    }

    function test14_nonIssuerCannotIssue() public {
        bytes4 E = IAccessControl.AccessControlUnauthorizedAccount.selector;
        Assert.ok(reverts(outsider, abi.encodeCall(CredChain.issue, (address(student), h("x"), 0, "")), E), "outsider");
        Assert.ok(reverts(admin, abi.encodeCall(CredChain.issue, (address(student), h("x"), 0, "")), E), "admin without ISSUER_ROLE");
    }

    function test15_suspendedIssuerCannotIssue() public {
        succeeds(admin, abi.encodeCall(CredChain.suspendIssuer, (address(issuer))));
        Assert.ok(
            reverts(issuer, abi.encodeCall(CredChain.issue, (address(student), h("x"), 0, "")), IAccessControl.AccessControlUnauthorizedAccount.selector),
            "suspended issuer blocked"
        );
    }
}
