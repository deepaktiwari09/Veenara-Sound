#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    studio::run();
}

mod studio;
mod engine;
mod engine_client;
