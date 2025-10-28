import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import { EscrowGame } from "../target/types/escrow_game";
import { TOKEN_PROGRAM_ID, createMint, createAccount, mintTo, getAccount } from "@solana/spl-token";
import { assert } from "chai";

describe("escrow-game", () => {
  // Configure the client to use the local cluster.
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace.escrowGame as Program<EscrowGame>;

  // ✅ Define keypairs and PDAs before tests
  const playerA = anchor.web3.Keypair.generate();
  const playerB = anchor.web3.Keypair.generate();
  let stakeMint: anchor.web3.PublicKey;
  let playerATokenAccount: anchor.web3.PublicKey;
  let playerBTokenAccount: anchor.web3.PublicKey;

  // Derive PDA for the game account (must match how you derive it in your program)
  const [gamePda] = anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("game"), playerA.publicKey.toBuffer()],
    program.programId
  );

  // Derive PDA for the vault token account
  const [vaultPda] = anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("vault"), gamePda.toBuffer()],
    program.programId
  );

  const STAKE_AMOUNT = new anchor.BN(1_000_000); // 0.001 tokens
  const GAME_DURATION = 5; // 5 seconds for testing

  before(async () => {
    // Airdrop SOL to playerA and playerB for rent and fees
    const airdropSigA = await provider.connection.requestAirdrop(
      playerA.publicKey,
      2 * anchor.web3.LAMPORTS_PER_SOL
    );
    const airdropSigB = await provider.connection.requestAirdrop(
      playerB.publicKey,
      2 * anchor.web3.LAMPORTS_PER_SOL
    );
    await provider.connection.confirmTransaction(airdropSigA);
    await provider.connection.confirmTransaction(airdropSigB);

    // Create a mint for the stake token
    stakeMint = await createMint(
      provider.connection,
      playerA,
      playerA.publicKey, // mint authority
      null, // freeze authority
      9 // decimals
    );

    // Create token accounts for both players
    playerATokenAccount = await createAccount(
      provider.connection,
      playerA,
      stakeMint,
      playerA.publicKey
    );

    playerBTokenAccount = await createAccount(
      provider.connection,
      playerB,
      stakeMint,
      playerB.publicKey
    );

    // Mint tokens to both players
    await mintTo(
      provider.connection,
      playerA,
      stakeMint,
      playerATokenAccount,
      playerA.publicKey,
      10_000_000_000 // 10 tokens (with 9 decimals)
    );

    await mintTo(
      provider.connection,
      playerA,
      stakeMint,
      playerBTokenAccount,
      playerA.publicKey,
      10_000_000_000 // 10 tokens (with 9 decimals)
    );

    console.log("\n✅ Setup complete:");
    console.log("  Stake Mint:", stakeMint.toString());
    console.log("  Player A:", playerA.publicKey.toString());
    console.log("  Player A Token Account:", playerATokenAccount.toString());
    console.log("  Player B:", playerB.publicKey.toString());
    console.log("  Player B Token Account:", playerBTokenAccount.toString());
    console.log("  Game PDA:", gamePda.toString());
    console.log("  Vault PDA:", vaultPda.toString());
  });

  it("1. Initialize game - Player A creates game and deposits stake", async () => {
    const tx = await program.methods
      .initialize(new anchor.BN(GAME_DURATION), STAKE_AMOUNT)
      .accounts({
        playerA: playerA.publicKey,
        gameAccount: gamePda,
        stakeMint: stakeMint,
        vaultTokenAccount: vaultPda,
        playerATokenAccount: playerATokenAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([playerA])
      .rpc();

    console.log("\n✅ Initialize transaction signature:", tx);

    // Verify game account state
    const gameAccount = await program.account.game.fetch(gamePda);
    assert.equal(gameAccount.status, "waiting", "Game should be in waiting state");
    assert.ok(gameAccount.playerA.pubKey.equals(playerA.publicKey), "Player A should be set");
    assert.equal(gameAccount.playerA.score, 0, "Player A score should be 0");
    assert.equal(gameAccount.duration.toNumber(), GAME_DURATION, "Duration should match");
    assert.equal(
      gameAccount.requiredStakeAmount.toString(),
      STAKE_AMOUNT.toString(),
      "Stake amount should match"
    );

    // Verify vault received tokens
    const vaultAccount = await getAccount(provider.connection, vaultPda);
    assert.equal(
      vaultAccount.amount.toString(),
      STAKE_AMOUNT.toString(),
      "Vault should have Player A's stake"
    );

    console.log("  ✓ Game status:", gameAccount.status);
    console.log("  ✓ Vault balance:", vaultAccount.amount.toString());
  });

  it("2. Join game - Player B joins and deposits stake", async () => {
    const tx = await program.methods
      .joinGame(STAKE_AMOUNT)
      .accounts({
        playerB: playerB.publicKey,
        playerBTokenAccount: playerBTokenAccount,
        gameAccount: gamePda,
        vaultTokenAccount: vaultPda,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([playerB])
      .rpc();

    console.log("\n✅ Join game transaction signature:", tx);

    // Verify game account state
    const gameAccount = await program.account.game.fetch(gamePda);
    assert.equal(gameAccount.status, "active", "Game should be in active state");
    assert.ok(gameAccount.playerB.pubKey.equals(playerB.publicKey), "Player B should be set");
    assert.equal(gameAccount.playerB.score, 0, "Player B score should be 0");

    // Verify vault now has both stakes
    const vaultAccount = await getAccount(provider.connection, vaultPda);
    const expectedVaultBalance = STAKE_AMOUNT.mul(new anchor.BN(2));
    assert.equal(
      vaultAccount.amount.toString(),
      expectedVaultBalance.toString(),
      "Vault should have both players' stakes"
    );

    console.log("  ✓ Game status:", gameAccount.status);
    console.log("  ✓ Player B joined:", gameAccount.playerB.pubKey.toString());
    console.log("  ✓ Vault balance:", vaultAccount.amount.toString());
  });

  it("3. Start game - Player A starts the game", async () => {
    const tx = await program.methods
      .startGame()
      .accounts({
        playerA: playerA.publicKey,
        gameAccount: gamePda,
      })
      .signers([playerA])
      .rpc();

    console.log("\n✅ Start game transaction signature:", tx);

    // Verify game account state
    const gameAccount = await program.account.game.fetch(gamePda);
    assert.equal(gameAccount.status, "playing", "Game should be in playing state");
    assert.notEqual(gameAccount.startTime.toNumber(), 0, "Start time should be set");
    assert.notEqual(gameAccount.endTime.toNumber(), 0, "End time should be set");

    console.log("  ✓ Game status:", gameAccount.status);
    console.log("  ✓ Start time:", gameAccount.startTime.toString());
    console.log("  ✓ End time:", gameAccount.endTime.toString());
  });

  it("4. Conclude game - Player A wins", async () => {
    // Wait for game duration to pass
    console.log("\n⏳ Waiting for game duration to elapse...");
    await new Promise((resolve) => setTimeout(resolve, (GAME_DURATION + 1) * 1000));

    const playerAScoreBefore = await getAccount(provider.connection, playerATokenAccount);
    const playerBScoreBefore = await getAccount(provider.connection, playerBTokenAccount);

    const playerAScore = 100;
    const playerBScore = 50;

    const tx = await program.methods
      .concludeGame(playerAScore, playerBScore)
      .accounts({
        authority: playerA.publicKey,
        gameAccount: gamePda,
        vaultTokenAccount: vaultPda,
        playerATokenAccount: playerATokenAccount,
        playerBTokenAccount: playerBTokenAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([playerA])
      .rpc();

    console.log("✅ Conclude game transaction signature:", tx);

    // Verify game account state
    const gameAccount = await program.account.game.fetch(gamePda);
    assert.equal(gameAccount.status, "concluded", "Game should be concluded");
    assert.equal(gameAccount.playerA.score, playerAScore, "Player A score should be updated");
    assert.equal(gameAccount.playerB.score, playerBScore, "Player B score should be updated");

    // Verify vault is empty
    const vaultAccount = await getAccount(provider.connection, vaultPda);
    assert.equal(vaultAccount.amount.toString(), "0", "Vault should be empty");

    // Verify Player A received the winnings
    const playerAAfter = await getAccount(provider.connection, playerATokenAccount);
    const expectedWinnings = STAKE_AMOUNT.mul(new anchor.BN(2));
    const playerAGain = new anchor.BN(playerAAfter.amount.toString()).sub(
      new anchor.BN(playerAScoreBefore.amount.toString())
    );

    assert.equal(
      playerAGain.toString(),
      expectedWinnings.toString(),
      "Player A should receive both stakes"
    );

    console.log("  ✓ Game status:", gameAccount.status);
    console.log("  ✓ Player A score:", gameAccount.playerA.score);
    console.log("  ✓ Player B score:", gameAccount.playerB.score);
    console.log("  ✓ Player A winnings:", playerAGain.toString());
  });

  // Additional test for Player B winning
  it("5. Complete game flow - Player B wins", async () => {
    // Create new players for this test
    const playerA2 = anchor.web3.Keypair.generate();
    const playerB2 = anchor.web3.Keypair.generate();

    // Airdrop SOL
    const airdropA2 = await provider.connection.requestAirdrop(
      playerA2.publicKey,
      2 * anchor.web3.LAMPORTS_PER_SOL
    );
    const airdropB2 = await provider.connection.requestAirdrop(
      playerB2.publicKey,
      2 * anchor.web3.LAMPORTS_PER_SOL
    );
    await provider.connection.confirmTransaction(airdropA2);
    await provider.connection.confirmTransaction(airdropB2);

    // Create token accounts
    const playerA2TokenAccount = await createAccount(
      provider.connection,
      playerA2,
      stakeMint,
      playerA2.publicKey
    );
    const playerB2TokenAccount = await createAccount(
      provider.connection,
      playerB2,
      stakeMint,
      playerB2.publicKey
    );

    // Mint tokens
    await mintTo(
      provider.connection,
      playerA,
      stakeMint,
      playerA2TokenAccount,
      playerA.publicKey,
      10_000_000_000
    );
    await mintTo(
      provider.connection,
      playerA,
      stakeMint,
      playerB2TokenAccount,
      playerA.publicKey,
      10_000_000_000
    );

    // Derive PDAs for this game
    const [gamePda2] = anchor.web3.PublicKey.findProgramAddressSync(
      [Buffer.from("game"), playerA2.publicKey.toBuffer()],
      program.programId
    );
    const [vaultPda2] = anchor.web3.PublicKey.findProgramAddressSync(
      [Buffer.from("vault"), gamePda2.toBuffer()],
      program.programId
    );

    // Initialize
    await program.methods
      .initialize(new anchor.BN(GAME_DURATION), STAKE_AMOUNT)
      .accounts({
        playerA: playerA2.publicKey,
        gameAccount: gamePda2,
        stakeMint: stakeMint,
        vaultTokenAccount: vaultPda2,
        playerATokenAccount: playerA2TokenAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([playerA2])
      .rpc();

    // Join
    await program.methods
      .joinGame(STAKE_AMOUNT)
      .accounts({
        playerB: playerB2.publicKey,
        playerBTokenAccount: playerB2TokenAccount,
        gameAccount: gamePda2,
        vaultTokenAccount: vaultPda2,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([playerB2])
      .rpc();

    // Start
    await program.methods
      .startGame()
      .accounts({
        playerA: playerA2.publicKey,
        gameAccount: gamePda2,
      })
      .signers([playerA2])
      .rpc();

    // Wait for duration
    await new Promise((resolve) => setTimeout(resolve, (GAME_DURATION + 1) * 1000));

    const playerBBefore = await getAccount(provider.connection, playerB2TokenAccount);

    // Conclude with Player B winning
    await program.methods
      .concludeGame(40, 90) // Player B has higher score
      .accounts({
        authority: playerA2.publicKey,
        gameAccount: gamePda2,
        vaultTokenAccount: vaultPda2,
        playerATokenAccount: playerA2TokenAccount,
        playerBTokenAccount: playerB2TokenAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([playerA2])
      .rpc();

    // Verify Player B won
    const gameAccount2 = await program.account.game.fetch(gamePda2);
    const playerBAfter = await getAccount(provider.connection, playerB2TokenAccount);
    const playerBGain = new anchor.BN(playerBAfter.amount.toString()).sub(
      new anchor.BN(playerBBefore.amount.toString())
    );

    assert.equal(gameAccount2.status, "concluded");
    assert.equal(
      playerBGain.toString(),
      STAKE_AMOUNT.mul(new anchor.BN(2)).toString(),
      "Player B should win both stakes"
    );

    console.log("\n✅ Player B wins scenario:");
    console.log("  ✓ Player A score:", gameAccount2.playerA.score);
    console.log("  ✓ Player B score:", gameAccount2.playerB.score);
    console.log("  ✓ Player B winnings:", playerBGain.toString());
  });

  // Test for tie scenario
  it("6. Complete game flow - Tie", async () => {
    // Create new players for this test
    const playerA3 = anchor.web3.Keypair.generate();
    const playerB3 = anchor.web3.Keypair.generate();

    // Airdrop SOL
    const airdropA3 = await provider.connection.requestAirdrop(
      playerA3.publicKey,
      2 * anchor.web3.LAMPORTS_PER_SOL
    );
    const airdropB3 = await provider.connection.requestAirdrop(
      playerB3.publicKey,
      2 * anchor.web3.LAMPORTS_PER_SOL
    );
    await provider.connection.confirmTransaction(airdropA3);
    await provider.connection.confirmTransaction(airdropB3);

    // Create token accounts
    const playerA3TokenAccount = await createAccount(
      provider.connection,
      playerA3,
      stakeMint,
      playerA3.publicKey
    );
    const playerB3TokenAccount = await createAccount(
      provider.connection,
      playerB3,
      stakeMint,
      playerB3.publicKey
    );

    // Mint tokens
    await mintTo(
      provider.connection,
      playerA,
      stakeMint,
      playerA3TokenAccount,
      playerA.publicKey,
      10_000_000_000
    );
    await mintTo(
      provider.connection,
      playerA,
      stakeMint,
      playerB3TokenAccount,
      playerA.publicKey,
      10_000_000_000
    );

    // Derive PDAs
    const [gamePda3] = anchor.web3.PublicKey.findProgramAddressSync(
      [Buffer.from("game"), playerA3.publicKey.toBuffer()],
      program.programId
    );
    const [vaultPda3] = anchor.web3.PublicKey.findProgramAddressSync(
      [Buffer.from("vault"), gamePda3.toBuffer()],
      program.programId
    );

    // Initialize, Join, Start
    await program.methods
      .initialize(new anchor.BN(GAME_DURATION), STAKE_AMOUNT)
      .accounts({
        playerA: playerA3.publicKey,
        gameAccount: gamePda3,
        stakeMint: stakeMint,
        vaultTokenAccount: vaultPda3,
        playerATokenAccount: playerA3TokenAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([playerA3])
      .rpc();

    await program.methods
      .joinGame(STAKE_AMOUNT)
      .accounts({
        playerB: playerB3.publicKey,
        playerBTokenAccount: playerB3TokenAccount,
        gameAccount: gamePda3,
        vaultTokenAccount: vaultPda3,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([playerB3])
      .rpc();

    await program.methods
      .startGame()
      .accounts({
        playerA: playerA3.publicKey,
        gameAccount: gamePda3,
      })
      .signers([playerA3])
      .rpc();

    // Wait for duration
    await new Promise((resolve) => setTimeout(resolve, (GAME_DURATION + 1) * 1000));

    const playerA3Before = await getAccount(provider.connection, playerA3TokenAccount);
    const playerB3Before = await getAccount(provider.connection, playerB3TokenAccount);

    // Conclude with a tie
    await program.methods
      .concludeGame(75, 75) // Same score
      .accounts({
        authority: playerA3.publicKey,
        gameAccount: gamePda3,
        vaultTokenAccount: vaultPda3,
        playerATokenAccount: playerA3TokenAccount,
        playerBTokenAccount: playerB3TokenAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .signers([playerA3])
      .rpc();

    // Verify both players got their stakes back
    const playerA3After = await getAccount(provider.connection, playerA3TokenAccount);
    const playerB3After = await getAccount(provider.connection, playerB3TokenAccount);

    const playerA3Gain = new anchor.BN(playerA3After.amount.toString()).sub(
      new anchor.BN(playerA3Before.amount.toString())
    );
    const playerB3Gain = new anchor.BN(playerB3After.amount.toString()).sub(
      new anchor.BN(playerB3Before.amount.toString())
    );

    assert.equal(
      playerA3Gain.toString(),
      STAKE_AMOUNT.toString(),
      "Player A should get their stake back"
    );
    assert.equal(
      playerB3Gain.toString(),
      STAKE_AMOUNT.toString(),
      "Player B should get their stake back"
    );

    console.log("\n✅ Tie scenario:");
    console.log("  ✓ Both players scored 75");
    console.log("  ✓ Player A got back:", playerA3Gain.toString());
    console.log("  ✓ Player B got back:", playerB3Gain.toString());
  });
});
