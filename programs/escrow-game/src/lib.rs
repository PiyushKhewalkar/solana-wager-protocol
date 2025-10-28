use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};

declare_id!("6TYXj1ympiKEPxkJk3g6uasAMFXJcoNJ3p48VCH9uXn7");

#[program]
pub mod escrow_game {
    use super::*;

    // 1️⃣ Initialize the game (creates PDAs, stores config, deposits Player A's stake)
    pub fn initialize(ctx: Context<Initialize>, duration: i64, stake_amount: u64) -> Result<()> {
        msg!("Initializing game...");

        let game: &mut Account<'_, Game> = &mut ctx.accounts.game_account;

        game.player_a = Player {
            pub_key: ctx.accounts.player_a.key(),
            score: 0,
        };
        game.player_b = Player {
            pub_key: Pubkey::default(),
            score: 0,
        };
        game.status = "waiting".to_string();
        game.duration = duration;
        game.start_time = 0;
        game.end_time = 0;
        game.required_stake_amount = stake_amount;
        game.stake_mint = ctx.accounts.stake_mint.key();
        game.vault = ctx.accounts.vault_token_account.key();

        // Transfer Player A's stake into vault
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.player_a_token_account.to_account_info(),
                    to: ctx.accounts.vault_token_account.to_account_info(),
                    authority: ctx.accounts.player_a.to_account_info(),
                },
            ),
            stake_amount,
        )?;

        msg!("✅ Player A deposited {} tokens into vault", stake_amount);
        Ok(())
    }

    // 2️⃣ Player B joins and deposits stake
    pub fn join_game(ctx: Context<JoinGame>, stake_amount: u64) -> Result<()> {
        msg!("Player B joining game...");

        let game = &mut ctx.accounts.game_account;
        require!(game.status == "waiting", EscrowError::GameNotWaiting);

        // Transfer Player B's stake into vault
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.player_b_token_account.to_account_info(),
                    to: ctx.accounts.vault_token_account.to_account_info(),
                    authority: ctx.accounts.player_b.to_account_info(),
                },
            ),
            stake_amount,
        )?;

        game.player_b = Player {
            pub_key: ctx.accounts.player_b.key(),
            score: 0,
        };
        game.status = "active".to_string();

        msg!("✅ Player B joined; game is now active!");
        Ok(())
    }

    // 3️⃣ Start the game (sets start time)
    pub fn start_game(ctx: Context<StartGame>) -> Result<()> {
        msg!("Starting game...");

        let game = &mut ctx.accounts.game_account;
        require!(game.status == "active", EscrowError::GameNotActive);
        
        let clock = Clock::get()?;
        game.start_time = clock.unix_timestamp;
        game.end_time = clock.unix_timestamp + game.duration;
        game.status = "playing".to_string();

        msg!("✅ Game started at timestamp: {}, will end at: {}", game.start_time, game.end_time);
        Ok(())
    }

    // 4️⃣ Conclude the game and distribute rewards
    pub fn conclude_game(ctx: Context<ConcludeGame>, player_a_score: u32, player_b_score: u32) -> Result<()> {
        msg!("Concluding game...");

        let game = &mut ctx.accounts.game_account;
        require!(game.status == "playing", EscrowError::GameNotPlaying);

        // Check if game duration has elapsed
        let clock = Clock::get()?;
        require!(clock.unix_timestamp >= game.end_time, EscrowError::GameNotFinished);

        // Update scores
        game.player_a.score = player_a_score;
        game.player_b.score = player_b_score;

        // Save values we need before creating signer
        let player_a_key = game.player_a.pub_key;
        let stake_amount = game.required_stake_amount;

        // Create signer seeds for the game PDA
        let seeds = &[
            b"game".as_ref(),
            player_a_key.as_ref(),
            &[ctx.bumps.game_account],
        ];
        let signer = &[&seeds[..]];

        // Determine winner and distribute funds
        if player_a_score > player_b_score {
            msg!("Player A wins with score: {} vs {}", player_a_score, player_b_score);
            // Transfer all stakes to Player A
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.vault_token_account.to_account_info(),
                        to: ctx.accounts.player_a_token_account.to_account_info(),
                        authority: ctx.accounts.game_account.to_account_info(),
                    },
                    signer,
                ),
                stake_amount * 2,
            )?;
        } else if player_b_score > player_a_score {
            msg!("Player B wins with score: {} vs {}", player_b_score, player_a_score);
            // Transfer all stakes to Player B
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.vault_token_account.to_account_info(),
                        to: ctx.accounts.player_b_token_account.to_account_info(),
                        authority: ctx.accounts.game_account.to_account_info(),
                    },
                    signer,
                ),
                stake_amount * 2,
            )?;
        } else {
            msg!("It's a tie! Each player gets their stake back");
            // Transfer stake back to Player A
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.vault_token_account.to_account_info(),
                        to: ctx.accounts.player_a_token_account.to_account_info(),
                        authority: ctx.accounts.game_account.to_account_info(),
                    },
                    signer,
                ),
                stake_amount,
            )?;
            // Transfer stake back to Player B
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.vault_token_account.to_account_info(),
                        to: ctx.accounts.player_b_token_account.to_account_info(),
                        authority: ctx.accounts.game_account.to_account_info(),
                    },
                    signer,
                ),
                stake_amount,
            )?;
        }

        ctx.accounts.game_account.status = "concluded".to_string();
        msg!("✅ Game concluded!");
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct Game {
    pub player_a: Player,
    pub player_b: Player,
    #[max_len(20)]
    pub status: String,
    pub duration: i64,
    pub start_time: i64,
    pub end_time: i64,
    pub stake_mint: Pubkey,
    pub required_stake_amount: u64,
    pub vault: Pubkey,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, InitSpace)]
pub struct Player {
    pub pub_key: Pubkey,
    pub score: u32,
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub player_a: Signer<'info>,

    #[account(
        init,
        payer = player_a,
        space = 8 + Game::INIT_SPACE,
        seeds = [b"game", player_a.key().as_ref()],
        bump
    )]
    pub game_account: Account<'info, Game>,

    pub stake_mint: Account<'info, Mint>,

    #[account(
        init,
        payer = player_a,
        token::mint = stake_mint,
        token::authority = game_account,
        seeds = [b"vault", game_account.key().as_ref()],
        bump
    )]
    pub vault_token_account: Account<'info, TokenAccount>,

    #[account(mut)]
    pub player_a_token_account: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct JoinGame<'info> {
    #[account(mut)]
    pub player_b: Signer<'info>,

    #[account(mut)]
    pub player_b_token_account: Account<'info, TokenAccount>,

    // Reference the already-created game PDA
    #[account(
        mut,
        seeds = [b"game", game_account.player_a.pub_key.as_ref()],
        bump
    )]
    pub game_account: Account<'info, Game>,

    // Reference existing vault PDA
    #[account(
        mut,
        seeds = [b"vault", game_account.key().as_ref()],
        bump
    )]
    pub vault_token_account: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct StartGame<'info> {
    #[account(mut)]
    pub player_a: Signer<'info>,

    #[account(
        mut,
        seeds = [b"game", player_a.key().as_ref()],
        bump
    )]
    pub game_account: Account<'info, Game>,
}

#[derive(Accounts)]
pub struct ConcludeGame<'info> {
    /// CHECK: This is the authority that can conclude the game (could be Player A or an oracle)
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        mut,
        seeds = [b"game", game_account.player_a.pub_key.as_ref()],
        bump
    )]
    pub game_account: Account<'info, Game>,

    #[account(
        mut,
        seeds = [b"vault", game_account.key().as_ref()],
        bump
    )]
    pub vault_token_account: Account<'info, TokenAccount>,

    #[account(mut)]
    pub player_a_token_account: Account<'info, TokenAccount>,

    #[account(mut)]
    pub player_b_token_account: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

#[error_code]
pub enum EscrowError {
    #[msg("Game is not in waiting state.")]
    GameNotWaiting,
    #[msg("Game is not in active state.")]
    GameNotActive,
    #[msg("Game is not in playing state.")]
    GameNotPlaying,
    #[msg("Game duration has not elapsed yet.")]
    GameNotFinished,
}