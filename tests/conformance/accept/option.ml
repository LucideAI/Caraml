let safe_div a b = if b = 0 then None else Some (a / b)
let show = function Some v -> string_of_int v | None -> "none"
let () = print_endline (show (safe_div 10 2)); print_endline (show (safe_div 1 0))
let default d = function Some v -> v | None -> d
let () = print_int (default 0 (Some 3) + default 7 None); print_newline ()
let () = print_int (Option.get (Some 5)); print_newline ()
let () = print_endline (string_of_bool (Option.is_some (Some 1) && Option.is_none None))
let () = print_endline (show (Option.map succ (Some 1)))
let () = print_endline (show (List.find_opt (fun x -> x > 5) [1; 2; 3]))
