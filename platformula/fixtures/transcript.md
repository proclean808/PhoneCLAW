# Hermes discovery transcript

## User
Where does the vault live? Check https://help.obsidian.md/Files+and+folders/Vault

## Assistant
Do not guess. Probe for `.obsidian` markers first.

```bash
find / -maxdepth 6 -name ".obsidian" -type d
```
