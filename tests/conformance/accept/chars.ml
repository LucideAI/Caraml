let () = print_int (Char.code 'a'); print_newline ()
let () = print_char (Char.chr 66); print_newline ()
let () = print_int (int_of_char 'A' + 1); print_newline ()
let () = print_char (char_of_int 122); print_newline ()
let is_digit c = c >= '0' && c <= '9'
let () = print_endline (string_of_bool (is_digit '7' && not (is_digit 'x')))
