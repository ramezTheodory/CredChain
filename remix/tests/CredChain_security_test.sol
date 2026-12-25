// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Remix: Solidity Unit Testing plugin -> select this file -> Run. (validation, revocation, soulbound, pause, tests 16-29)
// remix_tests.sol is injected by Remix automatically.
import "remix_tests.sol";
import "./CredChainTestBase.sol";

contract CredChainSecurityTest is CredChainTestBase {

    // Remix only runs a beforeEach declared in the test contract itself, so forward to the base.
    function beforeEach() public override {
        super.beforeEach();
    }
    // ------------------------------------------------------------------
    // Input validation
    // ------------------------------------------------------------------

    function test16_zeroAddressAndZeroHash() public {
        Assert.ok(reverts(issuer, abi.encodeCall(CredChain.issue, (address(0), h("x"), 0, "")), CredChain.ZeroAddress.selector), "zero student");
        Assert.ok(reverts(issuer, abi.encodeCall(CredChain.issue, (address(student), bytes32(0), 0, "")), CredChain.ZeroHash.selector), "zero hash");
        Assert.ok(reverts(admin, abi.encodeCall(CredChain.addIssuer, (address(0), "X")), CredChain.ZeroAddress.selector), "zero issuer");
    }

    function test17_duplicateHashAcrossIssuers() public {
        succeeds(admin, abi.encodeCall(CredChain.addIssuer, (address(issuer2), "Other")));
        issueAs(issuer, address(student), "dup");
        bytes memory again = abi.encodeCall(CredChain.issue, (address(student2), h("dup"), 0, ""));
        Assert.ok(reverts(issuer, again, CredChain.DuplicateHash.selector), "same issuer");
        Assert.ok(reverts(issuer2, again, CredChain.DuplicateHash.selector), "other issuer");
    }

    function test18_expiryInThePastOrNow() public {
        Assert.ok(reverts(issuer, abi.encodeCall(CredChain.issue, (address(student), h("x"), uint64(block.timestamp), "")), CredChain.InvalidExpiry.selector), "now");
        Assert.ok(reverts(issuer, abi.encodeCall(CredChain.issue, (address(student), h("x"), uint64(block.timestamp - 1), "")), CredChain.InvalidExpiry.selector), "past");
    }

    function test19_batchLengthMismatch() public {
        address[] memory s = new address[](2);
        bytes32[] memory hs = new bytes32[](1);
        (s[0], s[1], hs[0]) = (address(student), address(student2), h("a"));
        Assert.ok(reverts(issuer, abi.encodeCall(CredChain.batchIssue, (s, hs, 0)), CredChain.LengthMismatch.selector), "mismatch");
    }

    function test20_batchCapOf50() public {
        address[] memory s = new address[](51);
        bytes32[] memory hs = new bytes32[](51);
        for (uint256 i = 0; i < 51; i++) {
            s[i] = address(student);
            hs[i] = keccak256(abi.encode("big", i));
        }
        Assert.ok(reverts(issuer, abi.encodeCall(CredChain.batchIssue, (s, hs, 0)), CredChain.BatchTooLarge.selector), "51 rejected");
    }

    function test21_batchIsAtomic() public {
        address[] memory s = new address[](2);
        bytes32[] memory hs = new bytes32[](2);
        (s[0], s[1], hs[0], hs[1]) = (address(student), address(student2), h("a"), h("a"));
        Assert.ok(reverts(issuer, abi.encodeCall(CredChain.batchIssue, (s, hs, 0)), CredChain.DuplicateHash.selector), "duplicate inside batch");
        Assert.equal(c.balanceOf(address(student)), uint256(0), "nothing minted");
        Assert.equal(status("a"), uint256(0), "NotFound");
    }

    // ------------------------------------------------------------------
    // Revocation rules
    // ------------------------------------------------------------------

    function test22_onlyOwnIssuerOrAdminCanRevoke() public {
        succeeds(admin, abi.encodeCall(CredChain.addIssuer, (address(issuer2), "Other")));
        issueAs(issuer, address(student), "cert-1");
        bytes memory r = abi.encodeCall(CredChain.revoke, (1, 1));
        Assert.ok(reverts(issuer2, r, CredChain.NotIssuerOf.selector), "other issuer");
        Assert.ok(reverts(outsider, r, CredChain.NotIssuerOf.selector), "outsider");
        Assert.ok(reverts(student, r, CredChain.NotIssuerOf.selector), "student");
    }

    function test23_suspendedIssuerCannotRevoke() public {
        issueAs(issuer, address(student), "cert-1");
        succeeds(admin, abi.encodeCall(CredChain.suspendIssuer, (address(issuer))));
        Assert.ok(reverts(issuer, abi.encodeCall(CredChain.revoke, (1, 2)), CredChain.NotIssuerOf.selector), "suspended issuer blocked");
        Assert.ok(succeeds(admin, abi.encodeCall(CredChain.revoke, (1, 2))), "admin still can");
    }

    function test24_revokeTwiceAndBadReason() public {
        issueAs(issuer, address(student), "cert-1");
        Assert.ok(reverts(issuer, abi.encodeCall(CredChain.revoke, (1, 0)), CredChain.InvalidReason.selector), "reason 0");
        Assert.ok(reverts(issuer, abi.encodeCall(CredChain.revoke, (1, 4)), CredChain.InvalidReason.selector), "reason 4");
        succeeds(issuer, abi.encodeCall(CredChain.revoke, (1, 1)));
        Assert.ok(reverts(issuer, abi.encodeCall(CredChain.revoke, (1, 1)), CredChain.AlreadyRevoked.selector), "twice");
    }

    function test25_revokeUnknownToken() public {
        Assert.ok(reverts(admin, abi.encodeCall(CredChain.revoke, (99, 1)), IERC721Errors.ERC721NonexistentToken.selector), "unknown id");
    }

    // ------------------------------------------------------------------
    // Soulbound
    // ------------------------------------------------------------------

    function test26_transfersAreBlocked() public {
        issueAs(issuer, address(student), "cert-1");
        bytes4 E = CredChain.Soulbound.selector;
        Assert.ok(reverts(student, abi.encodeWithSignature("transferFrom(address,address,uint256)", address(student), address(outsider), 1), E), "transferFrom");
        Assert.ok(reverts(student, abi.encodeWithSignature("safeTransferFrom(address,address,uint256)", address(student), address(outsider), 1), E), "safeTransferFrom");
        Assert.ok(reverts(student, abi.encodeWithSignature("safeTransferFrom(address,address,uint256,bytes)", address(student), address(outsider), 1, ""), E), "safeTransferFrom+data");
    }

    function test27_approvedSpenderStillCannotTransfer() public {
        issueAs(issuer, address(student), "cert-1");
        Assert.ok(succeeds(student, abi.encodeWithSignature("approve(address,uint256)", address(outsider), 1)), "approve works");
        Assert.ok(
            reverts(outsider, abi.encodeWithSignature("transferFrom(address,address,uint256)", address(student), address(outsider), 1), CredChain.Soulbound.selector),
            "approved transfer blocked"
        );
        Assert.equal(c.ownerOf(1), address(student), "still owned by student");
    }

    // ------------------------------------------------------------------
    // Pause
    // ------------------------------------------------------------------

    function test28_pauseBlocksIssuingButAdminCanStillRevoke() public {
        issueAs(issuer, address(student), "cert-1");
        Assert.ok(succeeds(admin, abi.encodeCall(CredChain.pause, ())), "pause");
        Assert.ok(reverts(issuer, abi.encodeCall(CredChain.issue, (address(student), h("x"), 0, "")), Pausable.EnforcedPause.selector), "issue paused");
        Assert.ok(reverts(issuer, abi.encodeCall(CredChain.revoke, (1, 1)), Pausable.EnforcedPause.selector), "issuer revoke paused");
        Assert.equal(status("cert-1"), uint256(1), "verify still works");
        Assert.ok(succeeds(admin, abi.encodeCall(CredChain.revoke, (1, 2))), "admin revokes while paused");
        Assert.ok(succeeds(admin, abi.encodeCall(CredChain.unpause, ())), "unpause");
        Assert.ok(issueAs(issuer, address(student), "after-unpause"), "issuing works again");
    }

    function test29_constructorRejectsZeroAdmin() public {
        try new CredChain(address(0)) {
            Assert.ok(false, "should have reverted");
        } catch (bytes memory ret) {
            Assert.ok(selectorOf(ret) == CredChain.ZeroAddress.selector, "ZeroAddress");
        }
    }
}
