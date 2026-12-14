let describe n = match n with
  | 0 -> "zero"
  | 1 | 2 | 3 -> "small"
  | n when n < 0 -> "negative"
  | _ -> "big"
let () = List.iter (fun n -> print_endline (describe n)) [0; 2; -5; 100]
let f = function x when x > 0 -> 1 | 0 -> 0 | _ -> -1
let () = print_int (f (-3)); print_int (f 0); print_int (f 9); print_newline ()
let is_vowel = function 'a' | 'e' | 'i' | 'o' | 'u' -> true | _ -> false
let () = print_endline (string_of_bool (is_vowel 'e' && not (is_vowel 'z')))
let greet = function "fr" -> "bonjour" | "en" -> "hello" | _ -> "?"
let () = print_endline (greet "fr")
let b = match true with true -> 1 | false -> 0
let () = print_int b; print_newline ()
